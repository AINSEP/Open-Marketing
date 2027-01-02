import { report, type Reporter } from '../observability/evidence.js';
import { routineStop } from '../observability/routine-stop.js';
import { createHash } from 'node:crypto';
import type { RoutineJobHandler } from '@jini-ai/daemon';
import { approvalPayloadSchema, type CallContext, type ClockPort, type ConfirmationCard, type IdPort, type RunEvent, type UnitOfWork } from '@open-marketing/contracts';
import { appendAlerts } from '../alerts/index.js';
import type { OwnerRunPort } from '../ports.js';
import { runDeadlineMs } from '../run-limits.js';

type Result = { status: 'succeeded' | 'failed'; text?: string; summary?: string; error?: string; errorCode?: string };
type JobStart = { routine: { id: string; name: string }; runId: string; input: unknown; catchUp: boolean; slotAt: number | null; signal: AbortSignal };
type AgentRunInput = { prompt: string; notifyWhen: 'always' | 'judged' };
// Jini reads this verdict but does not ask the model for it.
const verdictRequest = '\n\nEnd your reply with only a JSON object {"notify": boolean, "text": string}: whether the owner needs to hear about this, and what to tell them.';
/** Mirrors the Jini handler factory's starter. */
export type StartAgentRun = (context: JobStart) => { refs?: Record<string, string>; completion: Promise<Result> };
type Deps = { reporter?: Reporter; runs: OwnerRunPort; context: CallContext; unit: UnitOfWork; clock: ClockPort; ids: IdPort };
type Transcript = { status: string; text: string; cards: Map<string, ConfirmationCard>; settled: Map<string, string> };
type Delivery = { conversationId?: string; late: boolean };

const pollMs = 1_000;
// A few in a row, so one busy database read does not end the watch on a run that is still going.
const readAttempts = 5;

/** One key per occurrence, shared with the delivery port so each scheduled run raises one notice. */
export function routineNoticeKey({ runId }: { runId: string }): string {
    return createHash('sha256').update(JSON.stringify(['routine', runId])).digest('hex');
}

/** Recurring assistant runs over the same run path a chat uses. An approval card is never answered here:
 * it expires with the run and the owner is told the action was not done.
 * @example const runs = createRoutineRuns({ runs: owner, context, unit, clock, ids }); runs.start(jobContext);
 * @complexity O(run events) per run; polls only while a run is active.
 */
export function createRoutineRuns(required: Deps) {
    const active = new Set<string>();
    const inflight = new Set<Promise<Result>>();
    const windows = new Map<string, { from: number; to: number }>();
    const deliveries = new Map<string, Delivery>();
    const now = () => required.clock.now({});

    async function notice(input: { job: JobStart; body: string; conversationId?: string }): Promise<void> {
        const title = input.job.routine.name.slice(0, 200) || 'Scheduled run';
        const appended = await appendAlerts({ context: required.context, unit: required.unit, clock: required.clock, ids: required.ids,
            candidates: [{ kind: 'reminder', dedupKey: routineNoticeKey(input.job), title, body: input.body.slice(0, 4000),
                ...(input.conversationId ? { conversationId: input.conversationId } : {}) }] });
        if (!appended.ok) throw new Error(appended.error.message);
    }

    async function perform(job: JobStart): Promise<Result> {
        const late = job.catchUp ? 'This ran late because the app was closed or asleep.\n' : '';
        const context = { ...required.context, correlationId: required.ids.next({}), traceId: required.ids.next({}) };
        const input = job.input as AgentRunInput;
        const prompt = input.notifyWhen === 'judged' ? input.prompt + verdictRequest : input.prompt;
        const started = await required.runs.start({ context, prompt }, { automation: true });
        if (!started.ok) {
            await notice({ job, body: late + 'NOT done: the assistant could not start. ' + started.error.message });
            return failed({ code: 'ROUTINE_RUN_NOT_STARTED', message: started.error.message });
        }
        const { runId, conversationId } = started.value;
        deliveries.set(job.runId, { conversationId, late: job.catchUp });
        active.add(runId);
        try {
            const transcript = await follow({ runs: required.runs, context, runId, signal: job.signal });
            const missed = notDone(transcript);
            const said = input.notifyWhen === 'judged' ? withoutVerdict({ text: transcript.text }) : transcript.text;
            if (missed) await notice({ job, conversationId, body: late + missed + (said ? '\n\n' + said : '') });
            const text = input.notifyWhen === 'judged' ? fencedVerdict({ text: transcript.text }) : transcript.text;
            if (transcript.status === 'completed') return { status: 'succeeded', text };
            return unfinished({ signal: job.signal, status: transcript.status });
        } finally { active.delete(runId); }
    }

    /** A turn that came due while the previous one was still going is dropped, not queued. */
    function overlapped(job: JobStart): boolean {
        const last = windows.get(job.routine.id);
        return job.slotAt !== null && !!last && job.slotAt > last.from && job.slotAt <= last.to;
    }

    function cancellation(job: JobStart) {
        const error: unknown = job.signal.reason;
        const source = error instanceof Error && 'cancelSource' in error ? error.cancelSource : undefined;
        const limit = routineStop({ signal: job.signal })?.code === 'ROUTINE_LIMIT_REACHED' ? 'limit' : undefined;
        const step = typeof source === 'string' && ['user', 'shutdown', 'lease_lost', 'limit'].includes(source) ? source : limit ?? 'unknown';
        report({ reporter: required.reporter, error, operation: 'routine.cancel', step, runId: job.runId });
    }

    const start: StartAgentRun = job => {
        if (overlapped(job)) return { completion: Promise.resolve(failed({ code: 'ROUTINE_STILL_RUNNING', message: 'Skipped: the previous run was still going.' })) };
        const from = now();
        const stopped = () => cancellation(job);
        if (job.signal.aborted) stopped();
        else job.signal.addEventListener('abort', stopped, { once: true });
        const completion = perform(job).finally(() => {
            job.signal.removeEventListener('abort', stopped);
            windows.set(job.routine.id, { from, to: now() });
            inflight.delete(completion);
        });
        inflight.add(completion);
        return { completion };
    };

    return {
        start,
        delivery: ({ runId }: { runId: string }) => deliveries.get(runId),
        isScheduledRun: ({ runId }: { runId?: string }) => !!runId && active.has(runId),
        async settled(_required: Record<string, never>) { await Promise.allSettled(inflight); },
    };
}

/** The Jini agent-run handler with OM's run deadline, which covers a card waiting to expire. */
export function agentRunHandler(required: { create(input: { startRun: StartAgentRun }): RoutineJobHandler; startRun: StartAgentRun }): RoutineJobHandler {
    const handler = required.create({ startRun: required.startRun });
    return { ...handler, defaultLimits: { ...handler.defaultLimits, timeMs: runDeadlineMs } };
}

function failed({ code, message }: { code: string; message: string }): Result {
    return { status: 'failed', errorCode: code, error: code + ': ' + message };
}

/** Jini's handler accepts only succeeded or failed, so the code says when a run was stopped rather than broken. */
function unfinished({ signal, status }: { signal: AbortSignal; status: string }): Result {
    const stop = routineStop({ signal });
    if (stop) return { status: 'failed', errorCode: stop.code, error: stop.message };
    if (status === 'cancelled') return failed({ code: 'ROUTINE_RUN_CANCELED', message: 'The assistant run was cancelled.' });
    return failed({ code: 'ROUTINE_RUN_NOT_COMPLETED', message: 'The assistant run ' + status + '.' });
}

type Watch = { runs: OwnerRunPort; context: CallContext; runId: string; signal: AbortSignal };

/** The next page of events, or why the watch has to end. */
async function readPage(required: Watch & { after: number }) {
    for (let failures = 1; ; failures += 1) {
        if (required.signal.aborted) return 'cancelled' as const;
        const page = await required.runs.events({ context: required.context, runId: required.runId, after: required.after });
        if (page.ok) return page.value;
        // Cancel before giving up: an unwatched run must not carry on as an ordinary chat run.
        if (failures >= readAttempts) return 'interrupted' as const;
        await pause({ signal: required.signal });
    }
}

async function follow(required: Watch): Promise<Transcript> {
    const transcript: Transcript = { status: 'running', text: '', cards: new Map(), settled: new Map() };
    let after = 0;
    for (;;) {
        const page = await readPage({ ...required, after });
        if (typeof page === 'string') return stop({ ...required, transcript, status: page });
        after = absorb({ transcript, events: page.events, after });
        const more = page.events.length > 0;
        if (page.status !== 'running' && !more) return { ...transcript, status: page.status };
        if (!more) await pause({ signal: required.signal });
    }
}

async function stop(required: { runs: OwnerRunPort; context: CallContext; runId: string; transcript: Transcript; status: string }): Promise<Transcript> {
    await required.runs.cancel({ context: required.context, runId: required.runId });
    return { ...required.transcript, status: required.status };
}

/** Fold a page of events into the transcript and return where to read from next. */
function absorb({ transcript, events, after }: { transcript: Transcript; events: readonly RunEvent[]; after: number }): number {
    for (const event of events) collect({ transcript, event });
    return events.at(-1)?.sequence ?? after;
}

function collect({ transcript, event }: { transcript: Transcript; event: RunEvent }): void {
    if (event.kind === 'delta') {
        transcript.text += (event.payload as { text?: string }).text ?? '';
        return;
    }
    const approval = approvalPayloadSchema.safeParse(event.payload);
    if (!approval.success) return;
    if (approval.data.type === 'confirmation') transcript.cards.set(approval.data.card.cardId, approval.data.card);
    else transcript.settled.set(approval.data.cardId, approval.data.status);
}

// Each way a card can end up says something different; claiming "not done" too readily gets things sent twice.
const outcomes = [
    { statuses: [undefined, 'cancelled'], say: ({ what }: { what: string }) => 'NOT done, because nobody approved it: ' + what + '.' },
    { statuses: ['interrupted'], say: ({ what }: { what: string }) => 'NOT done, it was stopped before it started: ' + what + '.' },
    { statuses: ['unknown'], say: ({ what }: { what: string }) => 'May have been done, check before you repeat it: ' + what + '.' },
];

/** What the owner must be told the run did not do, or may not have done; undefined when nothing was left open. */
function notDone(transcript: Transcript): string | undefined {
    const cards = [...transcript.cards.values()];
    const lines = outcomes.flatMap(({ statuses, say }) => {
        const matching = cards.filter(card => statuses.includes(transcript.settled.get(card.cardId)));
        return matching.length ? [say({ what: matching.map(describeCard).join('; ') })] : [];
    });
    if (transcript.status !== 'completed') lines.push('The assistant run did not finish; some steps may already be done.');
    return lines.length ? lines.join(' ') + ' Open the chat to check or ask again.' : undefined;
}

function describeCard(card: ConfirmationCard): string {
    return card.reviewTitle ?? String(card.arguments.tool ?? card.classification);
}

/** Jini reads a verdict only as the whole reply or a closing ```json block, but a model often closes with bare
 * JSON or an untagged block after its prose. */
function fencedVerdict({ text }: { text: string }): string {
    return text.replace(/(?:```(?:json)?\s*)?(\{\s*"(?:notify|text)"\s*:(?:(?!\{\s*"(?:notify|text)"\s*:)[\s\S])*\})\s*(?:```)?\s*$/i, '```json\n$1\n```');
}

/** The judged verdict is for the scheduler, not for the owner to read. */
function withoutVerdict({ text }: { text: string }): string {
    return text.replace(/\s*(?:```(?:json)?\s*)?\{\s*"(?:notify|text)"\s*:[\s\S]*\}\s*(?:```)?\s*$/, '');
}

function pause({ signal }: { signal: AbortSignal }): Promise<void> {
    return new Promise(resolve => {
        const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
        const timer = setTimeout(done, pollMs);
        signal.addEventListener('abort', done, { once: true });
    });
}
