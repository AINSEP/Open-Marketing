import { ChildProcess, spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { callContextSchema, runEventSchema, startRunSchema, type RunEvent, type StartRunRequest } from '@open-marketing/contracts';
import type { createAgentControlClient } from '../src/agent-client/index.js';
import type { HttpRuntime } from '../src/cli/http.js';
import { agentProviderEnvironment, awaitReadiness, createLocalAgent, createNodeAgentEffects } from '../src/composition/agent.js';
import type { AssistantRuns } from '../src/runs.js';

// The Node adapter owns spawn; substitute the process boundary only. No child OS process is started.
vi.mock('node:child_process', async importOriginal => ({
    ...await importOriginal<typeof import('node:child_process')>(),
    spawn: vi.fn(),
}));

const childOrigin = 'http://127.0.0.1:31000';
const readyPrefix = 'OM_AGENT_READY ';
const context = callContextSchema.parse({ scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' });

function childFixture({ pid }: { pid: number }) {
    return Object.assign(new ChildProcess(), { pid, stdout: new PassThrough(), stderr: new PassThrough() });
}

function deadlineFixture() {
    const deadlines: { timeoutMs: number; abort(): void; dispose: ReturnType<typeof vi.fn> }[] = [];
    const deadline: HttpRuntime['deadline'] = { create({ timeoutMs }) {
        const controller = new AbortController();
        const dispose = vi.fn();
        deadlines.push({ timeoutMs, abort: () => controller.abort(), dispose });
        return { signal: controller.signal, dispose };
    } };
    return { deadlines, deadline };
}

it.each([
    { label: 'malformed JSON', line: readyPrefix + '{', childPid: 42 },
    { label: 'a different child PID', line: readyPrefix + JSON.stringify({ origin: childOrigin, pid: 43 }), childPid: 42 },
    { label: 'a non-positive matching PID', line: readyPrefix + JSON.stringify({ origin: childOrigin, pid: 0 }), childPid: 0 },
    ...[
        { label: 'HTTPS', origin: 'https://127.0.0.1:31000' },
        { label: 'localhost instead of the IPv4 loopback address', origin: 'http://localhost:31000' },
        { label: 'no port', origin: 'http://127.0.0.1' },
        { label: 'credentials', origin: 'http://user:pass@127.0.0.1:31000' },
        { label: 'a query', origin: childOrigin + '/?q=1' },
        { label: 'a fragment', origin: childOrigin + '/#fragment' },
        { label: 'a path', origin: childOrigin + '/ready' },
    ].map(({ label, origin }) => ({ label, line: readyPrefix + JSON.stringify({ origin, pid: 42 }), childPid: 42 })),
])('rejects a readiness record with $label and detaches its listeners', async ({ line, childPid }) => {
    const child = childFixture({ pid: childPid });
    const { deadlines, deadline } = deadlineFixture();
    const runtime: HttpRuntime = { ids: { next: () => 'unused' }, env: {}, deadline,
        async fetch() { throw new Error('Unexpected readiness fetch'); } };
    const readiness = awaitReadiness({ child, runtime });
    child.stdout.write(line + '\n');
    expect(await readiness).toStrictEqual({ ok: false, error: {
        code: 'unavailable', message: 'Sandbox agent emitted an invalid readiness record', retryable: false,
    } });
    expect(deadlines.map(entry => entry.timeoutMs)).toStrictEqual([15000]);
    expect(deadlines.map(entry => entry.dispose.mock.calls)).toStrictEqual([[[{}]]]);
    expect([child.stdout.listenerCount('data'), child.listenerCount('error'), child.listenerCount('exit')]).toStrictEqual([0, 0, 0]);
});

function eventFor(required: { run: StartRunRequest; kind: RunEvent['kind']; sequence: number; text?: string }): RunEvent {
    const { run, kind, sequence, text } = required;
    return runEventSchema.parse({ protocolVersion: 1, eventId: 'event-' + sequence, runId: run.runId, sequence,
        correlationId: run.context.correlationId, traceId: run.context.traceId, kind, payload: text === undefined ? {} : { text } });
}

function modelRuns(options: { beforeRecord?: (input: { event: RunEvent }) => Promise<void> } = {}) {
    const saved = new Map<string, RunEvent[]>();
    let runSequence = 0;
    const persistence: AssistantRuns = {
        // Like the stored runs, admit a new delivery before it takes a run ID.
        async start({ beforeAccept, launch }) {
            const admission = beforeAccept?.();
            if (admission && !admission.ok) return admission;
            return launch({ runId: 'run-' + ++runSequence, conversationId: 'chat', mode: 'model', expiresAt: 10000 });
        },
        async record({ event }) {
            await options.beforeRecord?.({ event });
            const events = saved.get(event.runId) ?? [];
            events.push(event);
            saved.set(event.runId, events);
            return { ok: true, value: undefined };
        },
        async events({ runId, after }) {
            const events = saved.get(runId);
            if (!events) return { ok: false, error: { code: 'forbidden', message: 'Run unavailable in owner scope', retryable: false } };
            const last = events.at(-1)?.kind;
            const status = last === 'ended' ? 'completed' : last === 'cancelled' ? 'cancelled' : 'running';
            return { ok: true, value: { runId, status, events: events.filter(event => event.sequence > after) } };
        },
        async context() { return { ok: true, value: { mode: 'local-sandbox' } }; },
        async initialize() { return { ok: true, value: undefined }; },
    };
    return { persistence, saved };
}

type Control = ReturnType<typeof createAgentControlClient>;
const success = { ok: true, value: undefined } as const;

function supervisorFixture(options: Parameters<typeof modelRuns>[0] & Pick<Parameters<typeof createLocalAgent>[0], 'onRevoked'> = {}) {
    const child = childFixture({ pid: 42 });
    const spawnChild = vi.mocked(spawn);
    spawnChild.mockImplementationOnce(() => {
        queueMicrotask(() => child.stdout.write(readyPrefix + JSON.stringify({ origin: childOrigin + '/', pid: child.pid }) + '\n'));
        return child;
    });
    const termSent = Promise.withResolvers<void>();
    const killSent = Promise.withResolvers<void>();
    const kill = vi.spyOn(child, 'kill').mockImplementation(signal => {
        if (signal === 'SIGTERM') termSent.resolve();
        if (signal === 'SIGKILL') killSent.resolve();
        return true;
    });
    let sequence = 0;
    const ids = { next: () => 'fixture-' + ++sequence };
    const effects = createNodeAgentEffects({ projectRoot: tmpdir(), stateRoot: tmpdir(), ids });
    const { deadlines, deadline } = deadlineFixture();
    vi.spyOn(effects.runtime.deadline, 'create').mockImplementation(deadline.create);
    const { persistence, saved } = modelRuns(options);
    const batches = new Map<string, RunEvent[]>();
    const start = vi.fn<Control['start']>(async input => ({ ok: true, value: { runId: input.runId, status: 'requested' } }));
    const events = vi.fn<Control['events']>(async function* ({ runId }) {
        for (const value of batches.get(runId) ?? []) yield { ok: true, value };
    });
    const cancel = vi.fn<Control['cancel']>(async ({ request }) => ({ ok: true, value: { runId: request.runId, status: 'cancelled' } }));
    const control: Control = { start, events, cancel,
        async closeLiveChat() { throw new Error('Unexpected live chat close'); },
        async inventory() { throw new Error('Unexpected inventory read'); },
        async health() { return { ok: true, value: { protocolVersion: 1, ready: true, runtime: 'available' } }; },
    };
    const bindControl = vi.fn(() => control);
    const dispatches = new Map(['run-1', 'run-2', 'run-3'].map(runId => [runId, Promise.withResolvers<void>()]));
    const observer = { observe(event: { operation: string; runId?: string }) {
        if (event.operation === 'server.agent.start' && event.runId) dispatches.get(event.runId)?.resolve();
    } };
    const agent = createLocalAgent({ effects, clock: { now: () => 1000 }, ids, observer, randomToken: () => 'a'.repeat(64),
        persistence, control: bindControl, onRevoked: options.onRevoked });
    return { agent, child, kill, termSent, killSent, batches, start, events, cancel, bindControl, dispatches, deadlines, saved, spawnChild, effects, observer };
}

async function startRun(required: { fixture: ReturnType<typeof supervisorFixture>; index: number }) {
    const { fixture: f, index } = required;
    expect(await f.agent.owner.start({ context, prompt: 'Fixture prompt' })).toStrictEqual({
        ok: true, value: { runId: 'run-' + (index + 1), conversationId: 'chat', mode: 'model', status: 'pending', expiresAt: 10000 },
    });
    const run = startRunSchema.parse(f.start.mock.calls[index]?.[0]);
    expect(run.prompt).toBe('Fixture prompt');
    const dispatch = f.dispatches.get(run.runId);
    if (!dispatch) throw new Error('Missing dispatch signal');
    await dispatch.promise;
    return run;
}

async function verifyAdmission(required: { fixture: ReturnType<typeof supervisorFixture>; run: StartRunRequest }) {
    const { fixture: f, run } = required;
    const record = (event: RunEvent) => f.agent.callbacks.record({ grant: run.grant, event });
    const started = eventFor({ run, kind: 'started', sequence: 1 });
    const denied = { ok: false, error: { code: 'limit_exceeded', message: 'Run event bound or sequence exceeded', retryable: false } };
    const accepted = { ok: true, value: { recorded: true } };
    expect(await record(eventFor({ run, kind: 'delta', sequence: 1, text: 'first event must start' }))).toStrictEqual(denied);
    expect(await record(eventFor({ run, kind: 'started', sequence: 2 }))).toStrictEqual(denied);
    expect(await record(started)).toStrictEqual(accepted);
    let bytes = Buffer.byteLength(JSON.stringify(started));
    const largeDelta = 'x'.repeat(65536);
    for (let sequence = 2; sequence <= 32; sequence++) {
        const event = eventFor({ run, kind: 'delta', sequence, text: largeDelta });
        expect(await record(event)).toStrictEqual(accepted);
        bytes += Buffer.byteLength(JSON.stringify(event));
    }
    const lastDelta = eventFor({ run, kind: 'delta', sequence: 33, text: '' });
    const exactLimit = 2095104 - bytes - Buffer.byteLength(JSON.stringify(lastDelta));
    expect(await record(eventFor({ run, kind: 'delta', sequence: 33, text: 'x'.repeat(exactLimit + 1) }))).toStrictEqual(denied);
    expect(await record(eventFor({ run, kind: 'delta', sequence: 33, text: 'x'.repeat(exactLimit) }))).toStrictEqual(accepted);
    const ended = eventFor({ run, kind: 'ended', sequence: 34 });
    f.batches.set(run.runId, [ended]);
    expect(await f.agent.owner.events({ context, runId: run.runId, after: 33 })).toStrictEqual({
        ok: true, value: { runId: run.runId, status: 'completed', events: [ended] },
    });
    expect(f.saved.get(run.runId)?.length).toBe(34);
}

async function verifyReservedEventSlot(required: { fixture: ReturnType<typeof supervisorFixture>; run: StartRunRequest }) {
    const { fixture: f, run } = required;
    const record = (event: RunEvent) => f.agent.callbacks.record({ grant: run.grant, event });
    const accepted = { ok: true, value: { recorded: true } };
    expect(await record(eventFor({ run, kind: 'started', sequence: 1 }))).toStrictEqual(accepted);
    for (let sequence = 2; sequence <= 8191; sequence++) {
        expect(await record(eventFor({ run, kind: 'delta', sequence, text: 'x' }))).toStrictEqual(accepted);
    }
    expect(await record(eventFor({ run, kind: 'delta', sequence: 8192, text: 'x' }))).toStrictEqual({
        ok: false, error: { code: 'limit_exceeded', message: 'Run event bound or sequence exceeded', retryable: false },
    });
    const ended = eventFor({ run, kind: 'ended', sequence: 8192 });
    f.batches.set(run.runId, [ended]);
    expect(await f.agent.owner.events({ context, runId: run.runId, after: 8191 })).toStrictEqual({
        ok: true, value: { runId: run.runId, status: 'completed', events: [ended] },
    });
    expect(f.saved.get(run.runId)?.length).toBe(8192);
}

async function stopSupervisor(required: { fixture: ReturnType<typeof supervisorFixture> }) {
    const { fixture: f } = required;
    const first = f.agent.stop({});
    const second = f.agent.stop({});
    expect(first).toBe(second);
    expect(f.agent.pid({})).toBeNull();
    await f.termSent.promise;
    expect(f.kill.mock.calls).toStrictEqual([['SIGTERM']]);
    const graceful = f.deadlines.find(entry => entry.timeoutMs === 5000);
    if (!graceful) throw new Error('Missing graceful stop deadline');
    graceful.abort();
    await f.killSent.promise;
    expect(f.kill.mock.calls).toStrictEqual([['SIGTERM'], ['SIGKILL']]);
    Object.assign(f.child, { signalCode: 'SIGKILL' });
    f.child.emit('exit', null, 'SIGKILL');
    expect(await Promise.all([first, second])).toStrictEqual([success, success]);
    expect(f.deadlines.map(entry => entry.timeoutMs)).toStrictEqual([15000, 5000, 1000]);
    expect(f.child.listenerCount('exit')).toBe(0);
}

async function exitSupervisor({ fixture }: { fixture: ReturnType<typeof supervisorFixture> }) {
    Object.assign(fixture.child, { signalCode: 'SIGKILL' });
    fixture.child.emit('exit', null, 'SIGKILL');
    await fixture.agent.stop({});
}

it('supervises readiness, scoped run polling and cancellation, terminal event capacity, and one shared reap', async () => {
    const f = supervisorFixture();
    expect(await f.agent.owner.start({ context, prompt: 'Fixture prompt' })).toStrictEqual({
        ok: false, error: { code: 'unavailable', message: 'OM agent unavailable', retryable: false },
    });
    expect(await f.agent.grants.verify({ authorization: undefined })).toStrictEqual({
        ok: false, error: { code: 'unauthenticated', message: 'Scoped run credential required', retryable: false },
    });
    expect(await f.agent.owner.cancel({ context, runId: 'missing' })).toStrictEqual({
        ok: false, error: { code: 'forbidden', message: 'Run unavailable in owner scope', retryable: false },
    });
    try {
        expect(await f.agent.start({ serverUrl: 'http://127.0.0.1:32000' })).toStrictEqual(success);
        expect(f.agent.pid({})).toBe(42);
        expect(f.bindControl.mock.calls).toStrictEqual([[{ baseUrl: childOrigin, token: 'a'.repeat(64), runtime: f.effects.runtime, observer: f.observer }]]);
        const run = await startRun({ fixture: f, index: 0 });
        expect(await f.agent.grants.verify({ authorization: 'Bearer ' + run.runBearer })).toStrictEqual({ ok: true, value: run.grant });
        const event = eventFor({ run, kind: 'started', sequence: 1 });
        f.batches.set(run.runId, [event]);
        expect(await f.agent.owner.events({ context, runId: run.runId, after: 0 })).toStrictEqual({
            ok: true, value: { runId: run.runId, status: 'running', events: [event] },
        });
        expect(f.events.mock.calls).toStrictEqual([[{ runId: run.runId, after: 0, path: '/internal/v1/runs/run-1/events', authorization: 'Bearer ' + 'a'.repeat(64) }]]);
        expect(await f.agent.owner.cancel({ context, runId: run.runId })).toStrictEqual({
            ok: true, value: { runId: run.runId, status: 'cancelled' },
        });
        expect(f.cancel.mock.calls).toStrictEqual([[{ request: { protocolVersion: 1, runId: run.runId, reason: 'owner' },
            correlationId: context.correlationId, traceId: context.traceId }]]);
        const cancelled = f.saved.get(run.runId)?.at(-1);
        expect(cancelled).toStrictEqual({
            ...event, eventId: 'fixture-3', sequence: 2, kind: 'cancelled',
        });
        await verifyAdmission({ fixture: f, run: await startRun({ fixture: f, index: 1 }) });
        await verifyReservedEventSlot({ fixture: f, run: await startRun({ fixture: f, index: 2 }) });
        await stopSupervisor({ fixture: f });
        expect(f.spawnChild.mock.calls).toHaveLength(1);
    } finally { await exitSupervisor({ fixture: f }); }
});

it('keeps callback order after a rejected write while another run can persist independently', async () => {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const writeFailure = new Error('Persistence refused the write');
    let blocked = false;
    const f = supervisorFixture({ async beforeRecord({ event }) {
        if (event.runId !== 'run-1' || blocked) return;
        blocked = true;
        entered.resolve();
        await gate.promise;
    } });
    const accepted = { ok: true, value: { recorded: true } };
    try {
        expect(await f.agent.start({ serverUrl: 'http://127.0.0.1:32000' })).toStrictEqual(success);
        const run = await startRun({ fixture: f, index: 0 });
        const other = await startRun({ fixture: f, index: 1 });
        const started = eventFor({ run, kind: 'started', sequence: 1 });
        const delta = eventFor({ run, kind: 'delta', sequence: 2, text: 'second callback' });
        const otherStarted = eventFor({ run: other, kind: 'started', sequence: 1 });
        const first = f.agent.callbacks.record({ grant: run.grant, event: started });
        const rejected = expect(first).rejects.toBe(writeFailure);
        await entered.promise;

        const retry = f.agent.callbacks.record({ grant: run.grant, event: started });
        const next = f.agent.callbacks.record({ grant: run.grant, event: delta });
        expect(await f.agent.callbacks.record({ grant: other.grant, event: otherStarted })).toStrictEqual(accepted);
        expect(f.saved.get(other.runId)).toStrictEqual([otherStarted]);
        expect(f.saved.has(run.runId)).toBe(false);

        gate.reject(writeFailure);
        await rejected;
        expect(await Promise.all([retry, next])).toStrictEqual([accepted, accepted]);
        expect(f.saved.get(run.runId)).toStrictEqual([started, delta]);
    } finally { gate.resolve(); await exitSupervisor({ fixture: f }); }
});

it('revokes the grant immediately and persists cancellation after an accepted callback', async () => {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const f = supervisorFixture({ async beforeRecord({ event }) {
        if (event.kind !== 'started') return;
        entered.resolve();
        await gate.promise;
    } });
    try {
        expect(await f.agent.start({ serverUrl: 'http://127.0.0.1:32000' })).toStrictEqual(success);
        const run = await startRun({ fixture: f, index: 0 });
        const started = eventFor({ run, kind: 'started', sequence: 1 });
        const delta = eventFor({ run, kind: 'delta', sequence: 2, text: 'queued before cancellation' });
        const first = f.agent.callbacks.record({ grant: run.grant, event: started });
        await entered.promise;
        const queued = f.agent.callbacks.record({ grant: run.grant, event: delta });
        const cancellation = f.agent.owner.cancel({ context, runId: run.runId });
        expect(await f.agent.grants.verify({ authorization: 'Bearer ' + run.runBearer })).toStrictEqual({ ok: true, value: { ...run.grant, revoked: true } });
        expect(await f.agent.callbacks.context({ grant: run.grant })).toStrictEqual({
            ok: false, error: { code: 'expired', message: 'Run authority unavailable', retryable: false },
        });
        expect(f.cancel).not.toHaveBeenCalled();
        expect(f.saved.has(run.runId)).toBe(false);

        gate.resolve();
        expect(await first).toStrictEqual({ ok: true, value: { recorded: true } });
        expect(await queued).toStrictEqual({ ok: false, error: { code: 'expired', message: 'Run no longer accepts events', retryable: false } });
        expect(await cancellation).toStrictEqual({ ok: true, value: { runId: run.runId, status: 'cancelled' } });
        expect(f.saved.get(run.runId)).toStrictEqual([started, { ...started, eventId: 'fixture-3', sequence: 2, kind: 'cancelled' }]);
        expect(f.cancel).toHaveBeenCalledExactlyOnceWith({ request: { protocolVersion: 1, runId: run.runId, reason: 'owner' },
            correlationId: context.correlationId, traceId: context.traceId });
    } finally { gate.resolve(); await exitSupervisor({ fixture: f }); }
});

it('projects only the selected provider credentials, trimmed and without blanks, from the host environment', () => {
    expect(agentProviderEnvironment({ env: { OM_CLI_PROVIDER_ENV: ' SUBQ_API_KEY, ,SUBQ_API_KEY ', SUBQ_API_KEY: 'secret' } }))
        .toStrictEqual({ SUBQ_API_KEY: 'secret' });
    expect(agentProviderEnvironment({ env: { OM_CLI_PROVIDER_ENV: 'SUBQ_API_KEY' } })).toStrictEqual({});
    expect(agentProviderEnvironment({ env: {} })).toStrictEqual({});
});

it('passes on why the agent\'s own error event ended a run', async () => {
    const onRevoked = vi.fn(async () => {});
    const f = supervisorFixture({ onRevoked });
    try {
        expect(await f.agent.start({ serverUrl: 'http://127.0.0.1:32000' })).toStrictEqual(success);
        const run = await startRun({ fixture: f, index: 0 });
        const record = (event: RunEvent) => f.agent.callbacks.record({ grant: run.grant, event });
        await record(eventFor({ run, kind: 'started', sequence: 1 }));
        expect(await record({ ...eventFor({ run, kind: 'error', sequence: 2 }), payload: { code: 'unavailable', category: 'cli_failed', detail: 'No credit.' } })).toStrictEqual({ ok: true, value: { recorded: true } });
        expect(onRevoked).toHaveBeenCalledWith(expect.objectContaining({ runId: run.runId, status: 'interrupted', failure: { category: 'cli_failed', detail: 'No credit.' } }));
    } finally { await exitSupervisor({ fixture: f }); }
});

// An interrupted model stream has no category; the chat keeps its plain "could not continue" card (e2e case 58).
it('sends the browser no failure for an error event that names no category', async () => {
    const onRevoked = vi.fn(async () => {});
    const f = supervisorFixture({ onRevoked });
    try {
        expect(await f.agent.start({ serverUrl: 'http://127.0.0.1:32000' })).toStrictEqual(success);
        const run = await startRun({ fixture: f, index: 0 });
        const record = (event: RunEvent) => f.agent.callbacks.record({ grant: run.grant, event });
        await record(eventFor({ run, kind: 'started', sequence: 1 }));
        await record({ ...eventFor({ run, kind: 'error', sequence: 2 }), payload: { code: 'unavailable', detail: 'OpenAI stream interrupted: aborted' } });
        expect(onRevoked).toHaveBeenCalledWith(expect.not.objectContaining({ failure: expect.anything() }));
    } finally { await exitSupervisor({ fixture: f }); }
});
