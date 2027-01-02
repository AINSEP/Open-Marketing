import { createRoutineRuns } from '../src/composition/routine-runs.js';
/** Reminders and recurring runs through the bundled Jini Scheduler: real plugin, store and timer service; fake time only. */
import * as filesystem from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toolFailureDetailSchema, type CallContext, type RunEvent } from '@open-marketing/contracts';
import { createMemoryConfirmationExchange } from '@open-marketing/safety';
import { createOmTools } from '../src/om-tools.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { openRoutines } from '../src/composition/routines.js';
import { openRecorder } from './recorder.fixture.js';
import { bundledScheduler } from '../src/composition/serve.js';
import { timedRoutine } from '../src/observability/jobs.js';
import type { OwnerRunPort } from '../src/ports.js';
import { runDeadlineMs } from '../src/run-limits.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'routines', traceId: 'routines-trace' };
let stateRoot: string;
let native: Database.Database;
let sequence = 0;

beforeEach(async () => {
    stateRoot = await filesystem.mkdtemp(join(tmpdir(), 'om-routines-'));
    native = new Database(':memory:');
    native.exec(readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'));
});
afterEach(async () => {
    vi.useRealTimers();
    native.close();
    await filesystem.rm(stateRoot, { recursive: true, force: true });
});

/** A run port with no model: each run stays running for `lasts` milliseconds, then reports `events`. */
function fakeRuns(required: { lasts: number; events?: RunEvent[]; unreadable?: boolean }) {
    const started: { runId: string; at: number; prompt: string; automation?: boolean }[] = [];
    const cancelled: string[] = [];
    const port = {
        async start({ prompt }: { prompt: string }, options?: { automation?: boolean }) {
            const runId = 'run-' + String(started.length + 1);
            started.push({ runId, at: Date.now(), prompt, automation: options?.automation });
            return { ok: true, value: { runId, status: 'pending', conversationId: 'chat-' + runId } };
        },
        async events({ runId, after }: { runId: string; after: number }) {
            if (required.unreadable) return { ok: false, error: { code: 'unavailable', message: 'busy', retryable: true } };
            const done = Date.now() - started.find(run => run.runId === runId)!.at >= required.lasts;
            const events = done ? (required.events ?? []).filter(event => event.sequence > after) : [];
            return { ok: true, value: { runId, status: done ? 'completed' : 'running', events } };
        },
        async cancel({ runId }: { runId: string }) { cancelled.push(runId); return { ok: true, value: {} }; },
    } as unknown as OwnerRunPort;
    return { port, started, cancelled };
}

type RoutineInput = Parameters<typeof openRoutines>[0];
async function open(required: { runs: OwnerRunPort; leaseTtlMs?: number } & Pick<RoutineInput, 'notify' | 'jobSpan' | 'reporter'> = { runs: fakeRuns({ lasts: 0 }).port }) {
    const bundled = await bundledScheduler({ projectRoot: fileURLToPath(new URL('../../..', import.meta.url)) });
    const observer = { observe() {} };
    const routines = await openRoutines({ runs: required.runs, notify: required.notify, plugin: bundled!.plugin, stateRoot, fs: filesystem, context, observer,
        leaseTtlMs: required.leaseTtlMs, jobSpan: required.jobSpan, reporter: required.reporter,
        openSqlite: ({ path }) => new Database(path),
        unit: bindServerDatabase({ native, context, observer }).unit, timeZone: 'Europe/Berlin',
        clock: { now: () => Date.now() }, ids: { next: () => 'routine-test-' + String(++sequence).padStart(4, '0') } });
    routines.start();
    return routines;
}

async function call(required: { routines: Awaited<ReturnType<typeof open>>; name: string; input: unknown }) {
    if (!required.routines.tools.ok) throw new Error(required.routines.tools.error.message);
    const tool = required.routines.tools.value.find(entry => entry.name === required.name)!;
    const result = await tool.invoke({ context, input: required.input });
    expect(result).toMatchObject({ ok: true });
    return (result as { value: { saved: { id: string }; tellOwner: string } }).value;
}

const assistantRun = (required: { name: string; schedule: unknown }) => ({ ...required,
    job: { kind: 'agent-run', input: { prompt: 'Summarise last week', notifyWhen: 'always' } } });

const notices = () => (native.prepare('SELECT created_at, candidate FROM server_alert_notice ORDER BY created_at').all() as
    { created_at: number; candidate: string }[]).map(row => ({ at: new Date(row.created_at).toISOString(), ...JSON.parse(row.candidate) as { title: string; body: string; conversationId?: string } }));

it('reports a Library file named by a saved routine, so its bytes are kept', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    const routines = await open();
    try {
        await call({ routines, name: 'om_scheduler_create', input: { remind: { text: 'Post LIB:file-123', at: '2027-01-04T09:00:00Z' } } });
        expect(await routines.mentions({ ids: ['file-123'] })).toBe(true);
        expect(await routines.mentions({ ids: ['file-999'] })).toBe(false);
    } finally { await routines.stop({}); }
});

it('puts one notice in the feed when a reminder is due, and none again after a restart', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    let routines = await open();
    await call({ routines, name: 'om_scheduler_create', input: { remind: { text: 'Send the invoice', at: '2027-01-04T09:00:00Z' } } });
    await vi.advanceTimersByTimeAsync(3_600_000 + 60_000);
    await routines.stop({});
    routines = await open();
    await vi.advanceTimersByTimeAsync(600_000);
    await routines.stop({});
    expect(notices()).toMatchObject([{ title: 'Send the invoice', body: expect.stringContaining('Send the invoice') }]);
});

it('raises one desktop notice when a reminder comes due, and none for an assistant run', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    const shown: { id: string; title: string; body: string }[] = [];
    const options = { runs: fakeRuns({ lasts: 0 }).port, notify: (notice: (typeof shown)[number]) => { shown.push(notice); } };
    let routines = await open(options);
    await call({ routines, name: 'om_scheduler_create', input: { remind: { text: 'Send the invoice', at: '2027-01-04T09:00:00Z' } } });
    await call({ routines, name: 'om_scheduler_create', input: assistantRun({ name: 'Inbox check',
        schedule: { kind: 'once', at: Date.parse('2027-01-04T09:00:00Z'), timezone: 'UTC' } }) });
    await vi.advanceTimersByTimeAsync(3_600_000 + 60_000);
    await routines.stop({});
    routines = await open(options);
    await vi.advanceTimersByTimeAsync(600_000);
    await routines.stop({});
    expect(shown).toEqual([{ id: expect.stringMatching(/^[a-f0-9]{64}$/), title: 'Send the invoice', body: expect.stringContaining('Send the invoice') }]);
});

it('catches up once, saying when it was due, after the app was closed', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    let routines = await open();
    await call({ routines, name: 'om_scheduler_create', input: { remind: { text: 'Send the invoice', at: '2027-01-04T09:00:00Z' } } });
    await routines.stop({});
    vi.setSystemTime(Date.parse('2027-01-06T12:00:00Z'));
    routines = await open();
    await vi.advanceTimersByTimeAsync(600_000);
    await routines.stop({});
    expect(notices()).toMatchObject([{ body: expect.stringContaining('was due') }]);
});

it.each([
    { season: 'spring', from: '2027-03-21T12:00:00Z', first: '2027-03-22T08:00', second: '2027-03-29T07:00' },
    { season: 'autumn', from: '2027-10-24T12:00:00Z', first: '2027-10-25T07:00', second: '2027-11-01T08:00' },
])('keeps "every Monday at 9" on the wall clock across the $season change', async ({ from, first, second }) => {
    vi.useFakeTimers({ now: Date.parse(from) });
    // Keep visiting every due time without thousands of lease renewals during the simulated days.
    const routines = await open({ runs: fakeRuns({ lasts: 0 }).port, leaseTtlMs: 3_600_000 });
    await call({ routines, name: 'om_scheduler_create', input: { name: 'Monday review',
        schedule: { kind: 'weekly', weekday: 1, time: '09:00', timezone: 'Europe/Berlin' },
        job: { kind: 'reminder', input: { text: 'Review last week' } } } });
    await vi.advanceTimersByTimeAsync(9 * 86_400_000);
    await routines.stop({});
    expect(notices().map(notice => notice.at.slice(0, 16))).toEqual([first, second]);
}, 30_000);

it('says how often a scheduled assistant run costs, and asks before deleting a schedule', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    const routines = await open();
    const created = await call({ routines, name: 'om_scheduler_create', input: assistantRun({ name: 'Inbox check',
        schedule: { kind: 'cron', expression: '*/5 * * * *', timezone: 'UTC' } }) });
    expect(created.tellOwner).toContain('about 288 runs a day on their AI account');
    if (!routines.tools.ok) throw new Error(routines.tools.error.message);
    const remove = routines.tools.value.find(tool => tool.name === 'om_scheduler_delete')!;
    const stop = routines.tools.value.find(tool => tool.name === 'om_scheduler_cancel')!;
    expect(stop.prepareReview).toBeUndefined();
    expect(await remove.prepareReview!({ context, input: { id: created.saved.id } })).toMatchObject({ ok: true, value: {
        reviewTitle: 'Delete this schedule permanently?', reviewFacts: [
            { label: 'Schedule', value: expect.stringContaining('Inbox check') },
            { label: 'What happens', value: expect.stringContaining('history no longer shows') }] } });
    await routines.stop({});
});

it('says what an unanswered card left undone and links the chat', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    const card = { cardId: 'card', operationId: 'operation', argumentsDigest: 'a'.repeat(64), arguments: { tool: 'om_email_send' },
        allowedChoices: ['allow', 'cancel'], expiresAt: Date.parse('2027-01-04T09:05:00Z'), classification: 'write', reviewTitle: 'Send the newsletter' };
    const runs = fakeRuns({ lasts: 300_000, events: [
        { sequence: 1, kind: 'tool_requested', payload: { type: 'confirmation', card } },
        { sequence: 2, kind: 'tool_result', payload: { type: 'confirmation_resolved', cardId: 'card', operationId: 'operation', status: 'cancelled' } },
    ] as unknown as RunEvent[] });
    const routines = await open({ runs: runs.port });
    await call({ routines, name: 'om_scheduler_create', input: assistantRun({ name: 'Newsletter',
        schedule: { kind: 'once', at: Date.parse('2027-01-04T09:00:00Z'), timezone: 'Europe/Berlin' } }) });
    await vi.advanceTimersByTimeAsync(3_600_000 + 600_000);
    await routines.stop({});
    expect(notices()).toMatchObject([{ title: 'Newsletter', conversationId: 'chat-run-1',
        body: expect.stringContaining('NOT done, because nobody approved it: Send the newsletter. Open the chat to check or ask again.') }]);
});

it.each([
    { status: 'interrupted', says: 'NOT done, it was stopped before it started: Send the newsletter.' },
    { status: 'unknown', says: 'May have been done, check before you repeat it: Send the newsletter.' },
])('does not call a card that ended $status unapproved', async ({ status, says }) => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    const card = { cardId: 'card', operationId: 'operation', argumentsDigest: 'a'.repeat(64), arguments: { tool: 'om_email_send' },
        allowedChoices: ['allow', 'cancel'], expiresAt: Date.parse('2027-01-04T10:00:00Z'), classification: 'write', reviewTitle: 'Send the newsletter' };
    const runs = fakeRuns({ lasts: 1_000, events: [
        { sequence: 1, kind: 'tool_requested', payload: { type: 'confirmation', card } },
        { sequence: 2, kind: 'delta', payload: { text: 'Drafted it. {"notify": true, "text": "Check it"}' } },
        { sequence: 3, kind: 'tool_result', payload: { type: 'confirmation_resolved', cardId: 'card', operationId: 'operation', status } },
    ] as unknown as RunEvent[] });
    const routines = await open({ runs: runs.port });
    await call({ routines, name: 'om_scheduler_create', input: { name: 'Newsletter',
        schedule: { kind: 'once', at: Date.parse('2027-01-04T09:00:00Z'), timezone: 'UTC' },
        job: { kind: 'agent-run', input: { prompt: 'Send it', notifyWhen: 'judged' } } } });
    await vi.advanceTimersByTimeAsync(3_600_000 + 60_000);
    await routines.stop({});
    const body = notices().find(notice => notice.body.includes(says))!.body;
    expect(body).not.toContain('nobody approved');
    expect(body).not.toContain('"notify"');
});

it('cancels a run it can no longer read, and does not claim it did nothing', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    const runs = fakeRuns({ lasts: 0, unreadable: true });
    const routines = await open({ runs: runs.port });
    await call({ routines, name: 'om_scheduler_create', input: assistantRun({ name: 'Newsletter',
        schedule: { kind: 'once', at: Date.parse('2027-01-04T09:00:00Z'), timezone: 'UTC' } }) });
    await vi.advanceTimersByTimeAsync(3_600_000 + 60_000);
    await routines.stop({});
    expect(runs.cancelled).toEqual(['run-1']);
    expect(notices()).toMatchObject([{ body: expect.stringContaining('some steps may already be done') }]);
});

it.each(['agentId', 'model', 'skillId'])('refuses a schedule that sets %s, which a run would ignore', async field => {
    const routines = await open();
    if (!routines.tools.ok) throw new Error(routines.tools.error.message);
    const clock = { now: () => 1000 };
    const confirmations = createMemoryConfirmationExchange({ clock, ids: { next: () => 'fixture' },
        async recordAnswer() { return { ok: true, value: undefined }; } });
    const tools = createOmTools({ clock, confirmations, observer: { observe() {} }, definitions: async () => routines.tools,
        authorize: () => ({ ok: true, value: undefined }) });
    const input = { name: 'Inbox check', schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' },
        job: { kind: 'agent-run', input: { prompt: 'Check', notifyWhen: 'always', [field]: 'other' } } };
    try {
        const operationId = 'unsupported';
        await tools.dispatch({ context, call: { name: 'om_scheduler_create', input, operationId } });
        expect(await tools.operation({ context, operationId })).toMatchObject({ value: { status: 'failed',
            error: { code: 'invalid_input', message: expect.stringContaining('job.input.' + field + ' is not supported') } } });
    } finally { await tools.dispose({}); await routines.stop({}); }
});

it('words a refused stop so the assistant and the owner are told why', async () => {
    const routines = await open();
    const { saved } = await call({ routines, name: 'om_scheduler_create', input: { remind: { text: 'Send the invoice', at: '2030-01-04T08:15:00Z' } } });
    if (!routines.tools.ok) throw new Error(routines.tools.error.message);
    const cancel = routines.tools.value.find(tool => tool.name === 'om_scheduler_cancel')!;
    const result = await cancel.invoke({ context, input: { id: saved.id, runId: 'no-such-run' } });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('ROUTINE_RUN_NOT_ACTIVE') } });
    expect(toolFailureDetailSchema.safeParse(result.ok ? '' : result.error.message).success).toBe(true);
    await routines.stop({});
});

it('keeps reminders on time while assistant runs are waiting', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    const runs = fakeRuns({ lasts: 3_000_000 });
    const routines = await open({ runs: runs.port });
    const once = { kind: 'once', at: Date.parse('2027-01-04T08:10:00Z'), timezone: 'Europe/Berlin' };
    for (const name of ['First', 'Second', 'Third']) await call({ routines, name: 'om_scheduler_create', input: assistantRun({ name, schedule: once }) });
    await call({ routines, name: 'om_scheduler_create', input: { remind: { text: 'Send the invoice', at: '2027-01-04T08:15:00Z' } } });
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    expect(runs.started).toHaveLength(3);
    expect(notices()).toMatchObject([{ title: 'Send the invoice' }]);
    await routines.stop({});
});

it('skips a turn that comes due while the last run is still going', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    const runs = fakeRuns({ lasts: 15 * 60_000 });
    const routines = await open({ runs: runs.port });
    await call({ routines, name: 'om_scheduler_create', input: assistantRun({ name: 'Often',
        schedule: { kind: 'cron', expression: '*/10 * * * *', timezone: 'UTC' } }) });
    await vi.advanceTimersByTimeAsync(35 * 60_000);
    await routines.stop({});
    expect(runs.started.map(run => new Date(run.at).toISOString().slice(11, 16))).toEqual(['08:10', '08:30']);
    expect(runs.started.map(run => run.automation)).toEqual([true, true]);
});

it('lets a scheduled run add a reminder but not another assistant run', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    const runs = fakeRuns({ lasts: 3_000_000 });
    const routines = await open({ runs: runs.port });
    const at = Date.parse('2027-01-04T08:10:00Z');
    await call({ routines, name: 'om_scheduler_create', input: assistantRun({ name: 'Once', schedule: { kind: 'once', at, timezone: 'UTC' } }) });
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    if (!routines.tools.ok) throw new Error(routines.tools.error.message);
    const create = routines.tools.value.find(entry => entry.name === 'om_scheduler_create')!;
    const scheduled = { ...context, runId: runs.started[0]!.runId };
    const later = { kind: 'once', at: at + 3_600_000, timezone: 'UTC' };
    expect(await create.invoke({ context: scheduled, input: assistantRun({ name: 'Again', schedule: later }) }))
        .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await create.invoke({ context: scheduled, input: { remind: { text: 'Check it', at: '2027-01-04T10:00:00Z' } } }))
        .toMatchObject({ ok: true });
    await routines.stop({});
});

it.each([
    { shape: 'bare JSON', verdict: '{"notify": true, "text": "Two new leads"}' },
    { shape: 'untagged fence', verdict: '```\n{"notify": true, "text": "Two new leads"}\n```' },
    { shape: 'tagged fence', verdict: '```json\n{"notify": true, "text": "Two new leads"}\n```' },
])('tells the owner when a judged run ends its reply with a $shape verdict', async ({ verdict }) => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    const runs = fakeRuns({ lasts: 1_000, events: [
        { sequence: 1, kind: 'delta', payload: { text: 'I checked the inbox {today}.\n\n' + verdict } },
    ] as unknown as RunEvent[] });
    const routines = await open({ runs: runs.port });
    await call({ routines, name: 'om_scheduler_create', input: { name: 'Lead watch',
        schedule: { kind: 'once', at: Date.parse('2027-01-04T09:00:00Z'), timezone: 'UTC' },
        job: { kind: 'agent-run', input: { prompt: 'Check the inbox', notifyWhen: 'judged' } } } });
    await vi.advanceTimersByTimeAsync(3_600_000 + 60_000);
    await routines.stop({});
    expect(notices()).toMatchObject([{ title: 'Lead watch', body: 'Two new leads' }]);
});

it.each(['2027-01-04T08:00:00Z', '2027-01-31T08:00:00Z'])('describes a monthly assistant run from %s without quoting a weekly rate', async from => {
    vi.useFakeTimers({ now: Date.parse(from) });
    const routines = await open();
    try {
        const created = await call({ routines, name: 'om_scheduler_create', input: assistantRun({ name: 'Month start',
            schedule: { kind: 'cron', expression: '0 9 1 * *', timezone: 'Asia/Tokyo' } }) });
        expect(created.tellOwner).not.toContain('runs a week');
        expect(created.tellOwner).toContain('2027-02-01T00:00:00.000Z');
    } finally { await routines.stop({}); }
});

it.each(['shutdown', undefined])('keeps the optional source of cancellation %s without changing the result', async source => {
 const observer = { observe() {} };
 const record = vi.fn(() => { throw Error('offline'); });
 const runs = fakeRuns({ lasts: 1000 });
 const agent = createRoutineRuns({ runs: runs.port, context, unit: bindServerDatabase({ native, context, observer }).unit,
  reporter: { record }, clock: { now: Date.now }, ids: { next: () => String(++sequence) } });
 const reason = Object.assign(Error('private'), { cancelSource: source });
 const job = agent.start({ runId: 'routine-1', signal: AbortSignal.abort(reason), routine: { id: 'test', name: 'test' },
  input: { prompt: 'test' }, catchUp: false, slotAt: null });
 expect(await job.completion).toMatchObject({ status: 'failed' });
 expect(record).toHaveBeenCalledWith({ error: reason, operation: 'routine.cancel', step: source ?? 'unknown' },
  { attributes: { 'om.run_id': 'routine-1' } });
});

/** One scheduled assistant run, ended by `act`, as the local store holds it. */
async function recordedRun({ runs, act }: { runs: ReturnType<typeof fakeRuns>; act?: (required: { routines: Awaited<ReturnType<typeof open>>; id: string }) => Promise<void> }) {
    const recorder = await openRecorder();
    // The store reads a jump of its clock as a process that died, so this clock starts now.
    vi.useFakeTimers({ now: Date.now() });
    try {
        const { timing, reporter, port } = recorder.observability;
        let startedIn: string | undefined;
        const start = runs.port.start.bind(runs.port);
        runs.port.start = (required, options) => { startedIn = port.activeTraceIds?.()?.traceId; return start(required, options); };
        const routines = await open({ runs: runs.port, jobSpan: timing.job, reporter });
        const { saved } = await call({ routines, name: 'om_scheduler_create', input: assistantRun({ name: 'Recorded',
            schedule: { kind: 'once', at: Date.now() + 60_000, timezone: 'UTC' } }) });
        await vi.advanceTimersByTimeAsync(90_000);
        await act?.({ routines, id: saved.id });
        await vi.advanceTimersByTimeAsync(120_000);
        await routines.stop({});
        vi.useRealTimers();
        const spans = await recorder.spans({ name: 'job.run' });
        expect(spans).toHaveLength(1);
        // The run belongs to the job that started it.
        expect(startedIn).toBe(spans[0]!.traceId);
        return { span: [spans[0]!.outcome, spans[0]!.failed], jobs: (await recorder.jobs({})).map(row => [row.state, row.code]),
            errors: (await recorder.errors({})).map(row => [row.operation, row.message]) };
    } finally { vi.useRealTimers(); await recorder.close({}); }
}
const longRun = () => fakeRuns({ lasts: 3_600_000 });

it('records a scheduled run that finished as succeeded', async () => {
    expect(await recordedRun({ runs: fakeRuns({ lasts: 1000 }) })).toEqual({ span: ['ok', 0], jobs: [['succeeded', null]], errors: [] });
});

it('records a scheduled run somebody stopped as cancelled, not failed', async () => {
    const record = await recordedRun({ runs: longRun(), act: async ({ routines, id }) => {
        const history = await call({ routines, name: 'om_scheduler_history', input: { id } }) as unknown as { runId: string }[];
        await call({ routines, name: 'om_scheduler_cancel', input: { id, runId: history[0]!.runId } });
    } });
    expect(record).toMatchObject({ span: ['cancelled', 0], jobs: [['canceled', 'cancelled']] });
    expect(record.errors.map(([operation]) => operation)).toEqual(['routine.cancel']);
});

it('records a scheduled run that reached its own time cap as limited', async () => {
    const record = await recordedRun({ runs: longRun(), act: async () => { await vi.advanceTimersByTimeAsync(runDeadlineMs); } });
    expect(record).toMatchObject({ span: ['limited', 1], jobs: [['failed', 'limit_exceeded']] });
    expect(record.errors).toEqual(expect.arrayContaining([['job.run', expect.stringContaining('time cap')], ['routine.cancel', expect.stringMatching(/^limit:/)]]));
});

it('records a scheduled run that could not start as failed', async () => {
    const runs = fakeRuns({ lasts: 0 });
    runs.port.start = async () => ({ ok: false, error: { code: 'unavailable', message: 'No assistant', retryable: true } });
    expect(await recordedRun({ runs })).toEqual({ span: ['error', 1], jobs: [['failed', 'routine_run_not_started']],
        errors: [['job.run', 'ROUTINE_RUN_NOT_STARTED: No assistant']] });
});

it('records a handler that throws while it starts', async () => {
    const recorder = await openRecorder();
    try {
        const thrown = new TypeError('no starter');
        const handler = timedRoutine({ handler: { kind: 'agent-run', start() { throw thrown; } } as never }, { job: recorder.observability.timing.job });
        await expect(handler.start({} as never).completion).rejects.toBe(thrown);
        expect(await recorder.jobs({})).toEqual([expect.objectContaining({ name: 'agent-run', state: 'failed' })]);
        expect(await recorder.errors({})).toEqual([expect.objectContaining({ operation: 'job.run', message: 'no starter' })]);
    } finally { await recorder.close({}); }
});
