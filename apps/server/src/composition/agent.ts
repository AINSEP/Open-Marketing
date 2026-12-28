import type { AgentCrash } from './crash-channel.js';
import { observeFailureCause } from '../failure-detail.js';
/** Independent agent process and scoped authority; optional Jini persistence owns durable observation. */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { withFileLock, withOwnedTempRoot } from '@jini-ai/platform/fs';
import { agentScratchPrefix, agentScratchRoot, verifyScratchRoot } from './diagnostic-files.js';
import { join } from 'node:path';
import { createKeyedSerializer } from '@jini-ai/sidecar/supervisor';
import { z } from 'zod';
import type { CallContext, ChatFailure, ClockPort, IdPort, ObserverPort, Outcome, RunEvent, RunGrantMetadata, StartRunRequest } from '@open-marketing/contracts';
import { createAgentControlClient } from '../agent-client/index.js';
import { failure, routes, type HttpRuntime } from '../cli/http.js';
import type { AssistantRuns, RunAi } from '../runs.js';
import type { OwnerRunOptions, OwnerRunPort } from '../ports.js';
import { runSurface } from '../product-usage/capture.js';
import { runDeadlineMs } from '../run-limits.js';
import { chatFailureSchema, agentPluginsPayloadSchema, toolRequestedPayloadSchema, toolResultPayloadSchema, approvalPayloadSchema, cliFailureSchema, cliHostEnvironmentSchema, cliProviderEnvAllowed, cliProviderEnvValue, cliRunSchema, cliSessionSchema, modelFailureSchema, reportedUsageSchema } from '@open-marketing/contracts';
import { publicAssistantEvent } from '../conversation-cli-sessions.js';
import type { RunGrantVerifierPort, SandboxCallbacks } from '../inbound/om.js';
import type { FrontendSessions } from '../inbound/frontend.js';
import type { StudioScreen } from '@open-marketing/contracts';
import { readCliDiagnostics, type CliDiagnostic } from './agent-cli-diagnostics.js';
import { redactFailureText } from '../failure-detail.js';
import { createRunFailure, type AssistantTraceHost } from './assistant-trace.js';

type RunPage = z.infer<typeof routes.runEvents.schema>;
type RunStatus = RunPage['status'];
type AgentControl = ReturnType<typeof createAgentControlClient>;
type RunTrace = Pick<CallContext, 'correlationId' | 'traceId'>;
interface LocalRun {
    context: CallContext; grant: RunGrantMetadata; status: RunStatus; events: RunEvent[]; mode: 'sandbox' | 'model' | 'cli';
    bytes: number; controlReady: boolean; cancelOnStart?: RunTrace;
    cancellation?: ReturnType<OwnerRunPort['cancel']>;
    trace?: ReturnType<AssistantTraceHost['start']>;
    failure: ReturnType<typeof createRunFailure>;
    authenticatedOwner?: boolean;
}
interface AgentChild { origin: string; pid: number; stop(required: Record<string, never>): Promise<Outcome<void>> }
/** Concrete process/fetch effects are replaceable by the shared in-memory integration harness. */
export interface AgentEffects {
    runtime: HttpRuntime;
    launch(required: { serverUrl: string; instanceId: string; controlToken: string; grantKey: string; exited: () => void; cliDiagnostic?(input: CliDiagnostic): void }): Promise<Outcome<AgentChild>>;
}
/** Read at most 8 KiB of readiness output, check the child PID and a bare loopback origin.
 * Native stdout/exit callbacks resolve once. No raw child output enters owner DTOs or logs.
 */
export function awaitReadiness(required: { child: ChildProcess; runtime: HttpRuntime }): Promise<Outcome<{ origin: string; pid: number }>> {
    return new Promise(resolve => {
        const deadline = required.runtime.deadline.create({ timeoutMs: 15_000 });
        let output = '';
        function finish({ result }: { result: Outcome<{ origin: string; pid: number }> }) {
            deadline.dispose({}); deadline.signal.removeEventListener('abort', expired);
            required.child.stdout?.off('data', data); required.child.off('error', spawnFailed); required.child.off('exit', stopped);
            resolve(result);
        }
        function refuse({ message }: { message: string }) { finish({ result: failure({ code: 'unavailable', message }) }); }
        function expired() { refuse({ message: 'Sandbox agent readiness timed out after 15 seconds' }); }
        function invalid() { refuse({ message: 'Sandbox agent emitted an invalid readiness record' }); }
        function spawnFailed() { refuse({ message: 'Sandbox agent could not be started' }); }
        function stopped() {
            const { exitCode, signalCode } = required.child;
            refuse({ message: 'Sandbox agent exited before readiness' + (signalCode ? ' (' + signalCode + ')' : ' (exit code ' + exitCode + ')') });
        }
        function readData({ chunk }: { chunk: Buffer }) {
            output += chunk.toString('utf8');
            if (Buffer.byteLength(output) > 8192) { invalid(); return; }
            const newline = output.indexOf('\n');
            if (newline < 0) return;
            const line = output.slice(0, newline);
            try {
                if (!line.startsWith('OM_AGENT_READY ')) { invalid(); return; }
                const parsed = z.strictObject({ origin: z.url(), pid: z.number().int().positive() }).safeParse(JSON.parse(line.slice(15)) as unknown);
                if (!parsed.success || parsed.data.pid !== required.child.pid) { invalid(); return; }
                const url = new URL(parsed.data.origin);
                if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.search || url.hash || url.pathname !== '/') { invalid(); return; }
                finish({ result: { ok: true, value: { origin: url.origin, pid: parsed.data.pid } } });
            } catch { invalid(); }
        }
        // Node's data listener is retained for exact unsubscription during readiness cleanup.
        const data: Parameters<NonNullable<ChildProcess['stdout']>['on']>[1] = chunk => readData({ chunk });
        required.child.stdout?.on('data', data);
        required.child.once('error', spawnFailed); required.child.once('exit', stopped);
        deadline.signal.addEventListener('abort', expired, { once: true });
    });
}

function exited(required: { child: ChildProcess }): boolean {
    return required.child.exitCode !== null || required.child.signalCode !== null;
}

/** Wait for OS reaping, bounded by an injected deadline. Already-exited children resolve immediately. */
function waitForExit(required: { child: ChildProcess; runtime: HttpRuntime; timeoutMs: number }): Promise<boolean> {
    if (exited(required)) return Promise.resolve(true);
    return new Promise(resolve => {
        const deadline = required.runtime.deadline.create({ timeoutMs: required.timeoutMs });
        function finish({ value }: { value: boolean }) { deadline.dispose({}); deadline.signal.removeEventListener('abort', expired); required.child.off('exit', stopped); resolve(value); }
        function stopped() { finish({ value: true }); }
        function expired() { finish({ value: false }); }
        required.child.once('exit', stopped); deadline.signal.addEventListener('abort', expired, { once: true });
        if (exited(required)) stopped();
    });
}

/** SIGTERM first, SIGKILL only after five seconds; await reaping before scratch cleanup. */
async function stopChild(required: { child: ChildProcess; runtime: HttpRuntime }): Promise<Outcome<void>> {
    required.child.kill('SIGTERM');
    let stopped = !required.child.pid || await waitForExit({ ...required, timeoutMs: 5000 });
    if (!stopped) { required.child.kill('SIGKILL'); stopped = await waitForExit({ ...required, timeoutMs: 1000 }); }
    if (!stopped) return failure({ code: 'unavailable', message: 'Sandbox agent could not be reaped' });
    return { ok: true, value: undefined };
}

/** Node binding stays in server composition. The child gets a fresh cwd, its profile's Codex
 * store path, sandbox configuration and validated host login identity. No server keys, DB path or owner token.
 * @example const effects = createNodeAgentEffects({ projectRoot, stateRoot, ids });
 */
export function createNodeAgentEffects(required: { projectRoot: string; stateRoot: string; ids: IdPort; hostEnvironment?: Readonly<Record<string, string | undefined>>; externalDriverDirectory?: string; recordCrash?(input: AgentCrash): void }): AgentEffects {
    if (required.externalDriverDirectory && (process.env.NODE_ENV === 'production' || process.env.JINI_PACKAGED === '1' || process.versions.electron))
        throw new Error('External driver requires an unpackaged fixture host');
    const hostEnvironment = { ...agentProviderEnvironment({ env: required.hostEnvironment ?? {} }), ...agentHostEnvironment({ env: required.hostEnvironment ?? {} }),
        ...windowsRuntimeEnvironment({ env: required.hostEnvironment ?? {}, platform: process.platform }) };
    const runtime: HttpRuntime = { fetch, ids: required.ids, env: {}, deadline: { create({ timeoutMs }) {
        const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
        return { signal: controller.signal, dispose: () => clearTimeout(timer) };
    } } };
    return { runtime, launch: input => launchOwnedAgent({ runtime, input, stateRoot: required.stateRoot, recordCrash: required.recordCrash, spawnAgent: ({ directory }) =>
        spawn(process.execPath, [join(required.projectRoot, 'apps/agent/dist/composition/serve.js')], {
            cwd: directory, env: { ...hostEnvironment, OM_MODE: 'local-sandbox', OM_AGENT_SERVER_URL: input.serverUrl,
                OM_AGENT_CODEX_STORE: join(required.stateRoot, 'codex-state'),
                OM_AGENT_EXTERNAL_DRIVER_DIR: required.externalDriverDirectory,
                OM_AGENT_FAULT: agentFault({ env: required.hostEnvironment ?? {} }),
                OM_AGENT_INSTANCE_ID: input.instanceId, OM_AGENT_CONTROL_TOKEN: input.controlToken, OM_AGENT_GRANT_KEY: input.grantKey },
            stdio: ['ignore', 'pipe', 'pipe'], shell: false,
        }) }) };
}

type OwnedLaunch = { runtime: HttpRuntime; stateRoot: string; input: Parameters<AgentEffects['launch']>[0];
    spawnAgent(input: { directory: string }): ChildProcess; recordCrash?(input: AgentCrash): void };

/** The app's temporary-root lock spans the full owned process lifetime, including failed startup. */
async function launchOwnedAgent({ runtime, stateRoot, input, spawnAgent, recordCrash }: OwnedLaunch): Promise<Outcome<AgentChild>> {
    const started = Promise.withResolvers<Outcome<AgentChild>>();
    let cleanupFailed = false;
    const cleanup = prepareScratch({ stateRoot }).then(parent =>
        withOwnedTempRoot({ parent, prefix: agentScratchPrefix, id: randomUUID, fs, lock: withFileLock,
            async work({ root }) {
                const child = spawnAgent({ directory: root });
                const watched = watchAgentExit({ child, input, recordCrash });
                const stopChildExpected = () => {
                    watched.expectStop();
                    return stopChild({ child, runtime });
                };
                let stopping: Promise<Outcome<void>> | undefined;
                const stop = () => stopping ??= stopOwnedAgent({ stopChildExpected, cleanup: () => cleanup, failed: () => cleanupFailed });
                const ready = await prepareOwnedAgent({ child, runtime, input, stopChildExpected }).catch(async () => {
                    await stopChildExpected();
                    return failure<never>({ code: 'unavailable', message: 'Sandbox agent launch failed' });
                });
                started.resolve(ready.ok ? { ok: true, value: { ...ready.value, stop } } : ready);
                await watched.ended;
            },
        }, { onRemovalError: () => { cleanupFailed = true; } })).catch(() => {
        cleanupFailed = true;
        started.resolve(failure({ code: 'unavailable', message: 'Sandbox agent launch failed' }));
    });
    return started.promise;
}

async function prepareScratch({ stateRoot }: { stateRoot: string }): Promise<string> {
    const parent = await agentScratchRoot({ stateRoot });
    await fs.mkdir(parent, { recursive: true, mode: 0o700 });
    if (!await verifyScratchRoot({ parent })) throw new Error('Agent scratch directory must be private');
    return parent;
}

function watchAgentExit({ child, input, recordCrash }: Pick<OwnedLaunch, 'input' | 'recordCrash'> & { child: ChildProcess }) {
    const ended = Promise.withResolvers<void>();
    let expected = false;
    let settled = false;
    function finish(details: AgentCrash) {
        if (settled) return;
        settled = true;
        ended.resolve();
        try { if (!expected) recordCrash?.(details); }
        catch { /* Crash recording must not block run revocation. */ }
        input.exited();
    }
    child.once('exit', (exitCode, signal) => finish({ exitCode, reason: signal ?? (exitCode === 0 ? 'unexpected-exit' : 'nonzero-exit') }));
    child.once('error', () => finish({ exitCode: null, reason: 'spawn-error' }));
    return { ended: ended.promise, expectStop: () => { expected = true; } };
}

async function prepareOwnedAgent({ child, runtime, input, stopChildExpected }: Pick<OwnedLaunch, 'runtime' | 'input'> & {
    child: ChildProcess; stopChildExpected(): Promise<Outcome<void>>;
}) {
    readCliDiagnostics({ stream: child.stderr, receive: input.cliDiagnostic, exactSecrets: [input.controlToken, input.grantKey] });
    const ready = await awaitReadiness({ child, runtime });
    child.stdout?.resume();
    if (!ready.ok) await stopChildExpected();
    return ready;
}

async function stopOwnedAgent(required: { stopChildExpected(): Promise<Outcome<void>>; cleanup(): Promise<void>; failed(): boolean }): Promise<Outcome<void>> {
    const stopped = await required.stopChildExpected();
    if (!stopped.ok) return stopped;
    await required.cleanup();
    return required.failed() ? failure({ code: 'unavailable', message: 'Agent scratch cleanup failed' }) : stopped;
}

/** Only fixed sandbox event payloads may enter owner observation. No tools/business receipts. */
const sandboxEvent = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('started'), payload: z.strictObject({}) }),
    z.strictObject({ kind: z.literal('delta'), payload: z.strictObject({ text: z.literal('Sandbox response: OM agent subprocess is connected. No model or business action was executed.') }) }),
    z.strictObject({ kind: z.literal('ended'), payload: z.strictObject({}) }),
    z.strictObject({ kind: z.literal('cancelled'), payload: z.strictObject({}) }),
    z.strictObject({ kind: z.literal('error'), payload: z.strictObject({ code: z.literal('unavailable') }) }),
]);

function observe(required: { observer: ObserverPort; context: CallContext; operation: string; outcome: string }, optional: { vendorMessage?: string } = {}): void {
    try { required.observer.observe({ operation: required.operation, outcome: required.outcome, correlationId: required.context.correlationId, traceId: required.context.traceId, runId: required.context.runId, ...(optional.vendorMessage ? { vendorMessage: optional.vendorMessage } : {}) }); }
    catch { /* Diagnostics cannot widen or revoke committed authority. */ }
}

/** Cross-field event binding and fixed payload admission precede any mutation. */
/** Only a classified failure's category and bounded detail cross to the browser. An unclassified one keeps
 * the chat's plain interruption card, whose raw upstream text would say less. */
function reportedFailure({ event }: { event: RunEvent }): { failure?: ChatFailure } {
    if (event.kind !== 'error') return {};
    const failure = chatFailureSchema.strip().safeParse(event.payload).data;
    return failure?.category ? { failure } : {};
}

function validEvent(required: { run: LocalRun; event: RunEvent }): boolean {
    const { run, event } = required;
    return event.runId === run.grant.runId && event.correlationId === run.context.correlationId && event.traceId === run.context.traceId
        && event.operationId === undefined && event.argumentsDigest === undefined && event.incidentId === undefined
        && (run.mode === 'sandbox' ? sandboxEvent.safeParse({ kind: event.kind, payload: event.payload }).success : validModelPayload({ event, run }));
}

const modelEndedPayloadSchema = z.strictObject({ usage: reportedUsageSchema.optional() });
const cliEndedPayloadSchema = modelEndedPayloadSchema.extend({ cliSession: cliSessionSchema.optional(), cliRun: cliRunSchema.optional() });

/** Model display events use the shared payload contracts; tool execution stays in R3. */
function validModelPayload(required: { event: RunEvent; run: LocalRun }): boolean {
    const { kind, payload } = required.event;
    switch (kind) {
        case 'agent_plugins': return agentPluginsPayloadSchema.safeParse(payload).data?.conversationId === required.run.grant.conversationId;
        case 'delta': return z.strictObject({ text: z.string().max(65536) }).safeParse(payload).success;
        case 'ended': return (required.run.mode === 'cli' ? cliEndedPayloadSchema : modelEndedPayloadSchema).safeParse(payload).success;
        case 'error': return cliFailureSchema.safeParse(payload).success || modelFailureSchema.safeParse(payload).success;
        case 'tool_requested': return toolRequestedPayloadSchema.safeParse(payload).success || approvalPayloadSchema.safeParse(payload).success;
        case 'tool_result': return toolResultPayloadSchema.safeParse(payload).success || approvalPayloadSchema.safeParse(payload).success;
        default: return sandboxEvent.safeParse({ kind, payload }).success;
    }
}

function terminalStatus(required: { kind: RunEvent['kind'] }): RunStatus {
    switch (required.kind) {
        case 'ended': return 'completed';
        case 'cancelled': return 'cancelled';
        case 'error': return 'interrupted';
        default: return 'running';
    }
}

/** Sandbox has three fixed events; model and CLI turns share the ordered multi-event path. */
function orderedEvent(required: { run: LocalRun; event: RunEvent }): boolean {
    if (required.run.mode !== 'sandbox') return required.run.events.length === 0 ? required.event.kind === 'started' || required.event.kind === 'error' : required.event.kind !== 'started';
    return required.event.kind === 'error' || required.event.kind === 'cancelled'
        || required.event.kind === ['started', 'delta', 'ended'][required.run.events.length];
}

/** One bounded append; reserve the last event slot and 2 KiB for terminal evidence. */
function admitEvent(required: { run: LocalRun; event: RunEvent; clock: ClockPort }): Outcome<{ recorded: true }> {
    const { run, event } = required;
    if (run.status !== 'running' || run.grant.revoked || run.grant.expiresAt <= required.clock.now({})) return failure({ code: 'expired', message: 'Run no longer accepts events' });
    const bytes = Buffer.byteLength(JSON.stringify(event));
    const terminal = terminalStatus({ kind: event.kind }) !== 'running';
    if (run.events.length >= (terminal ? 8192 : 8191) || run.bytes + bytes > (terminal ? 2097152 : 2095104) || event.sequence !== run.events.length + 1 || !orderedEvent(required)) return failure({ code: 'limit_exceeded', message: 'Run event bound or sequence exceeded' });
    return { ok: true, value: { recorded: true } };
}
/** Only the server adds incident receipts. Retransmission checks still use the original agent event. */
function incidentEvent(required: { run: LocalRun; event: RunEvent }): RunEvent {
    const event = required.run.failure.event(required);
    const incidentId = required.run.trace?.incident(event);
    return incidentId ? { ...event, incidentId } : event;
}
function commitEvent(required: { run: LocalRun; event: RunEvent }): void {
    const { run, event } = required;
    run.bytes += Buffer.byteLength(JSON.stringify(event)); run.events.push(structuredClone(event));
    run.status = terminalStatus({ kind: event.kind });
    if (run.status !== 'running') run.grant.revoked = true;
}

/** Finished projections can be dropped because persisted history remains server-readable. */
function releaseFinishedRun(required: { runs: Map<string, LocalRun>; tokens: Map<string, LocalRun> }): Outcome<void> {
    if (required.runs.size < 32) return { ok: true, value: undefined };
    const finished = [...required.runs.values()].find(run => run.status !== 'running');
    if (!finished) return failure({ code: 'limit_exceeded', message: 'At most 32 simultaneous runs' });
    required.runs.delete(finished.grant.runId);
    for (const [token, run] of required.tokens) if (run === finished) required.tokens.delete(token);
    return { ok: true, value: undefined };
}

/** Server-owned token map, grants, cancellation and bounded run projection. There is one child,
 * no automatic restart; Jini persistence is supplied by the server composition root.
 * @example const agent = createLocalAgent({ effects, clock, ids, observer, randomToken });
 * @complexity <=32 live projections, <=8,192 events/2 MiB per run; reconciliation reads <=128 events.
 */
export function createLocalAgent(required: {
    effects: AgentEffects; clock: ClockPort; ids: IdPort; observer: ObserverPort;
    randomToken(required: Record<string, never>): string;
    control?: (required: { baseUrl: string; token: string; runtime: HttpRuntime; observer: ObserverPort }) => AgentControl;
    persistence?: AssistantRuns; frontend?: FrontendSessions; trace?: AssistantTraceHost; exactSecrets?: readonly string[];
    /** `failure` is why the agent's own error event ended the run. */
    onRevoked?(required: { context: CallContext; runId: string; status: Exclude<RunStatus, 'running'>; failure?: ChatFailure }): Promise<void>;
}) {
    const runs = new Map<string, LocalRun>();
    const tokens = new Map<string, LocalRun>();
    const writes = createKeyedSerializer({});
    const instanceId = required.ids.next({});
    const controlToken = required.randomToken({});
    const grantKey = required.randomToken({});
    const exactSecrets = [...(required.exactSecrets ?? []), controlToken, grantKey];
    let child: AgentChild | undefined;
    let client: AgentControl | undefined;
    let available = false;
    let stopping: Promise<Outcome<void>> | undefined;

    /** Revocation is immediate. Persist before a slow frontend or tool cleanup can hide interruption. */
    async function terminate(input: { run: LocalRun; status: 'cancelled' | 'interrupted'; detail?: string; expired?: true }): Promise<Outcome<void>> {
        input.run.grant.revoked = true;
        const code = input.expired ? 'expired' : 'unavailable';
        return writes.run({ key: input.run.grant.runId, fn: async () => {
            if (input.run.status !== 'running') return { ok: true, value: undefined };
            const event: RunEvent = { protocolVersion: 1, eventId: required.ids.next({}), runId: input.run.grant.runId,
                correlationId: input.run.context.correlationId, traceId: input.run.context.traceId,
                sequence: input.run.events.length + 1, kind: input.status === 'cancelled' ? 'cancelled' : 'error',
                payload: input.status === 'cancelled' ? {} : { code, ...(input.detail ? { detail: input.detail } : {}) } };
            const reported = incidentEvent({ run: input.run, event });
            if (required.persistence) {
                const saved = await required.persistence.record({ context: input.run.context, event: reported });
                if (!saved.ok) return saved;
            }
            input.run.status = input.status; input.run.events.push(event);
            input.run.trace?.observe(reported);
            observe({ ...required, context: input.run.context, operation: 'server.agent.run', outcome: input.status });
            const cleanup = cleanRevokedRun(input);
            if (input.status === 'cancelled') await cleanup;
            return { ok: true, value: undefined };
        } });
    }
    async function cleanRevokedRun({ run, status }: { run: LocalRun; status: 'cancelled' | 'interrupted' }): Promise<void> {
        try { await required.onRevoked?.({ context: run.context, runId: run.grant.runId, status }); }
        catch (error) {
            observeFailureCause({ observer: required.observer, context: run.context, operation: 'server.agent.cleanup', error }, { classOnly: true });
            observe({ ...required, context: run.context, operation: 'server.agent.cleanup', outcome: 'unavailable' });
    }
    }
    async function lost() {
        available = false;
        await Promise.allSettled([...runs.values()].map(run => terminate({ run, status: 'interrupted' })));
    }
    function cliDiagnostic({ runId, outcome, vendorMessage }: CliDiagnostic): void {
        const run = runs.get(runId);
        if (run?.mode === 'cli') observe({ ...required, context: run.context, operation: 'agent.cli.progress', outcome }, { vendorMessage });
    }

    function ownerRun(input: { context: CallContext; runId: string }): Outcome<LocalRun> {
        const run = runs.get(input.runId);
        if (!run || run.context.scope.ownerId !== input.context.scope.ownerId || run.context.scope.workspaceId !== input.context.scope.workspaceId) return failure({ code: 'forbidden', message: 'Run unavailable in owner scope' });
        return { ok: true, value: run };
    }

    function currentGrant(input: { grant: RunGrantMetadata }): Outcome<LocalRun> {
        const run = runs.get(input.grant.runId);
        if (!run || run.grant.grantId !== input.grant.grantId) return failure({ code: 'forbidden', message: 'Run grant mismatch' });
        if (run.grant.revoked || run.grant.expiresAt <= required.clock.now({})) return failure({ code: 'expired', message: 'Run authority unavailable' });
        return { ok: true, value: run };
    }

    async function revokeFinished({ run, event }: { run: LocalRun; event: RunEvent }): Promise<void> {
        if (run.status === 'running') return;
        await required.onRevoked?.({ context: run.context, runId: run.grant.runId, status: run.status, ...reportedFailure({ event }) });
    }

    /** Duplicates must match the entire validated event; gaps/conflicting IDs fail closed. */
    async function record(input: { grant: RunGrantMetadata; event: RunEvent }): Promise<Outcome<{ recorded: true }>> {
        const run = runs.get(input.grant.runId);
        if (!run || run.grant.grantId !== input.grant.grantId) return failure({ code: 'forbidden', message: 'Run grant mismatch' });
        return writes.run({ key: input.grant.runId, fn: () => recordEvent({ run, event: input.event }) });
    }
    async function recordEvent(input: { run: LocalRun; event: RunEvent }): Promise<Outcome<{ recorded: true }>> {
        const { run, event } = input;
        if (!validEvent({ run, event })) return failure({ code: 'invalid_input', message: 'Invalid sandbox event scope or payload' });
        const prior = run.events.find(value => value.sequence === event.sequence || value.eventId === event.eventId);
        if (prior) return JSON.stringify(prior) === JSON.stringify(event) ? { ok: true, value: { recorded: true } } : failure({ code: 'conflict', message: 'Conflicting run event identity' });
        const admitted = admitEvent({ run, event, clock: required.clock });
        if (!admitted.ok) return admitted;
        const reported = incidentEvent({ run, event });
        if (required.persistence) {
            const persisted = await required.persistence.record({ context: run.context, event: reported });
            if (!persisted.ok) return persisted;
        }
        commitEvent({ run, event });
        run.trace?.observe(reported);
        await revokeFinished({ run, event });
        observe({ ...required, context: run.context, operation: 'server.agent.event', outcome: event.kind });
        return { ok: true, value: { recorded: true } };
    }

    const grants: RunGrantVerifierPort = { async verify({ authorization }) {
        const run = tokens.get(authorization ?? '');
        if (!run) return failure({ code: 'unauthenticated', message: 'Scoped run credential required' });
        return { ok: true, value: structuredClone(run.grant) };
    } };
    const callbacks: SandboxCallbacks = {
        async context({ grant }) {
            const run = currentGrant({ grant });
            if (!run.ok) return run;
            return required.persistence ? required.persistence.context({ grant }) : { ok: true, value: { mode: 'local-sandbox' } };
        },
        async document(input) {
            const run = currentGrant(input);
            if (!run.ok) return run;
            if (!required.persistence?.document) return failure({ code: 'unavailable', message: 'Run document unavailable' });
            const result = await required.persistence.document(input);
            const current = currentGrant(input);
            return current.ok ? result : current;
        },
        async record(input) { const run = currentGrant(input); return run.ok ? record(input) : run; },
    };

    /** Reconcile a single bounded control page. A transport or validation failure interrupts,
     * and never retries or invents continuity. Callback/poll duplicates share the same append rule.
     */
    async function reconcile(input: { run: LocalRun; control: AgentControl }): Promise<void> {
        try {
            const source = input.control.events({ runId: input.run.grant.runId, after: input.run.events.length,
                path: '/internal/v1/runs/' + encodeURIComponent(input.run.grant.runId) + '/events', authorization: 'Bearer ' + controlToken });
            for await (const event of source) {
                if (!event.ok || !(await record({ grant: input.run.grant, event: event.value })).ok) { await terminate({ run: input.run, status: 'interrupted' }); break; }
            }
        } catch (error) {
            observeFailureCause({ observer: required.observer, context: input.run.context, operation: 'server.agent.reconcile', error }, { classOnly: true });
            await terminate({ run: input.run, status: 'interrupted' });
        }
    }

    async function cancelAgent(input: { control: AgentControl; runId: string; trace: RunTrace }): ReturnType<OwnerRunPort['cancel']> {
        const cancelled = await input.control.cancel({ request: { protocolVersion: 1, runId: input.runId, reason: 'owner' }, ...input.trace });
        if (!cancelled.ok || cancelled.value.runId !== input.runId) return failure({ code: 'unavailable', message: 'Authority revoked; agent cancellation unconfirmed' });
        return cancelled;
    }

    /** Only the control acknowledgement is detached. Refusals become events on the admitted run. */
    async function dispatchRun(input: { control: AgentControl; run: LocalRun; request: StartRunRequest }): Promise<void> {
        const { control, run, request } = input;
        const started = await control.start(request).catch(error => {
            observeFailureCause({ observer: required.observer, context: run.context, operation: 'server.agent.start', error }, { classOnly: true });
            return failure<never>({ code: 'unavailable', message: 'Agent start unavailable' });
        });
        if (!started.ok || started.value.runId !== request.runId) {
            const text = started.ok ? 'The agent returned a different run ID.' : started.error.message;
            if (!run.grant.revoked) await terminate({ run, status: 'interrupted', detail: redactFailureText({ text, exactSecrets: [...exactSecrets, request.runBearer ?? ''] }) });
            return;
        }
        run.controlReady = true;
        observe({ ...required, context: run.context, operation: 'server.agent.start', outcome: run.mode });
        const trace = run.cancelOnStart;
        run.cancelOnStart = undefined;
        if (trace) await (run.cancellation ??= cancelAgent({ control, runId: request.runId, trace }));
    }

    /** Control acceptance happens only after Jini has committed the question and assistant stub. */
    async function begin(input: { context: CallContext; prompt: string; runId: string; conversationId: string; mode: 'sandbox' | 'model' | 'cli'; expiresAt: number; ai?: RunAi; frontendSessionId?: string; frontendBindToken?: string; excludedAgentPluginIds?: string[]; watch?: boolean; screen?: StudioScreen; replyLength?: StartRunRequest['replyLength']; authenticatedOwner?: boolean }): ReturnType<OwnerRunPort['start']> {
        const control = client;
        if (!control || !available) return failure({ code: 'unavailable', message: 'OM agent unavailable' });
        const grant: RunGrantMetadata = { protocolVersion: 1, grantId: required.ids.next({}), agentInstanceId: instanceId,
            scope: structuredClone(input.context.scope), conversationId: input.conversationId, runId: input.runId,
            capabilities: input.mode === 'sandbox' ? ['context', 'events'] : ['context', 'events', input.mode, 'tools'],
            expiresAt: input.expiresAt, authenticationEpoch: required.clock.now({}), revoked: false };
        const context: CallContext = { ...structuredClone(input.context), runId: input.runId, principal: { kind: 'agent', agentInstanceId: instanceId, runId: input.runId } };
        const bound = required.frontend?.bindRun({ ...input, context });
        if (bound && !bound.ok) return required.persistence
            ? failure({ code: 'unavailable', message: 'Studio disconnected after the turn was saved.' }) : bound;
        const bearer = createHmac('sha256', grantKey).update(grant.grantId).digest('hex');
        const trace = required.trace?.start({ context, runId: input.runId, conversationId: input.conversationId, prompt: input.prompt, bearer, ai: input.ai });
        const diagnostics = createRunFailure({ exactSecrets: [...exactSecrets, bearer], trace: trace?.modelTrace });
        const run: LocalRun = { context, grant, status: 'running', events: [], mode: input.mode, bytes: 0, controlReady: false, trace, failure: diagnostics, authenticatedOwner: input.authenticatedOwner };
        runs.set(input.runId, run); tokens.set('Bearer ' + bearer, run);
        const request: StartRunRequest = { protocolVersion: 1, context, agentInstanceId: instanceId,
            conversationId: input.conversationId, runId: input.runId, grant, prompt: input.prompt,
            ...(input.mode !== 'sandbox' ? { runBearer: bearer, deadlineAt: grant.expiresAt } : {}), frontendSessionId: input.frontendSessionId, frontendBindToken: input.frontendBindToken, excludedAgentPluginIds: input.excludedAgentPluginIds, screen: input.frontendSessionId ? input.screen : undefined, replyLength: input.replyLength };
        void dispatchRun({ control, run, request }).catch(error =>
            observeFailureCause({ observer: required.observer, context, operation: 'server.agent.dispatch', error }, { classOnly: true }));
        return { ok: true, value: { runId: input.runId, status: 'pending', expiresAt: grant.expiresAt,
            conversationId: input.conversationId, mode: input.mode } };
    }

    const owner: OwnerRunPort = {
        async start({ context, prompt }, options: OwnerRunOptions = {}) {
            // Recovering a receipt does not consume capacity or require a live agent or attachment.
            const beforeAccept = (): Outcome<void> => {
                if (!available || !client) return failure({ code: 'unavailable', message: 'OM agent unavailable' });
                const attachment = required.frontend?.checkAttachment({ context, ...options });
                if (attachment && !attachment.ok) return attachment;
                return releaseFinishedRun({ runs, tokens });
            };
            if (required.persistence) {
                const { frontendSessionId, frontendBindToken, watch, screen, replyLength } = options;
                const excludedAgentPluginIds = options.excludedAgentPluginIds?.slice();
                const authenticatedOwner = options.authenticatedOwner === true && !options.automation && context.principal.kind === 'owner' && !context.runId;
                return required.persistence.start({ beforeAccept, context, prompt, typed: options.typed, conversationId: options.conversationId, attachments: options.attachments, surface: runSurface(options),
                    launch: input => begin({ ...input, context, prompt, frontendSessionId, frontendBindToken, excludedAgentPluginIds, watch, screen, replyLength, authenticatedOwner }) });
            }
            const admission = beforeAccept();
            if (!admission.ok) return admission;
            if (options.attachments?.length) return failure({ code: 'invalid_input', message: 'Choose a local CLI or model connection to send attachments.' });
            return begin({ context, prompt, ...options, mode: 'sandbox', runId: required.ids.next({}), conversationId: options.conversationId ?? required.ids.next({}), expiresAt: required.clock.now({}) + runDeadlineMs });
        },
        async events(input) {
            const result = ownerRun(input);
            if (!result.ok) return required.persistence ? required.persistence.events(input) : result;
            const run = result.value;
            if (run.grant.expiresAt <= required.clock.now({})) await terminate({ run, status: 'interrupted', expired: true });
            if (run.controlReady && !run.grant.revoked && run.status === 'running' && client) await reconcile({ run, control: client });
            if (required.persistence) return required.persistence.events(input);
            const events = run.events.filter(event => event.sequence > input.after).slice(0, 128);
            const terminal = events.at(-1)?.kind;
            const status = events.length && !['ended', 'error', 'cancelled'].includes(terminal ?? '') ? 'running' : run.status;
            return { ok: true, value: { runId: input.runId, status, events: structuredClone(events.map(event => publicAssistantEvent({ event: incidentEvent({ run, event }) }))) } };
        },
        async cancel(input) {
            const result = ownerRun(input);
            if (!result.ok) return result;
            const run = result.value;
            if (run.status === 'cancelled') return { ok: true, value: { runId: input.runId, status: 'cancelled' } };
            if (run.status !== 'running') return failure({ code: 'conflict', message: 'Run already terminal' });
            const terminal = await terminate({ run, status: 'cancelled' });
            if (!terminal.ok) return terminal;
            if (!client) return failure({ code: 'unavailable', message: 'Authority revoked; agent control unavailable' });
            const trace = { correlationId: input.context.correlationId, traceId: input.context.traceId };
            if (!run.controlReady) {
                run.cancelOnStart = trace;
                return { ok: true, value: { runId: input.runId, status: 'cancelled' } };
            }
            return run.cancellation ??= cancelAgent({ control: client, runId: input.runId, trace });
        },
    };
    function authorizedToolRun(input: { context: CallContext }): Outcome<LocalRun> {
        const owned = ownerRun({ context: input.context, runId: input.context.runId ?? '' });
        if (!owned.ok) return owned;
        const run = owned.value;
        const principal = input.context.principal;
        if (principal.kind !== 'agent' || principal.runId !== run.grant.runId || principal.agentInstanceId !== instanceId
            || run.status !== 'running' || !run.grant.capabilities.includes('tools')) return failure({ code: 'forbidden', message: 'Tool run authority unavailable' });
        return currentGrant({ grant: run.grant });
    }
    function isAuthenticatedOwnerRun(input: { context: CallContext }): boolean {
        const current = authorizedToolRun(input);
        return current.ok && current.value.authenticatedOwner === true;
    }
    return { owner, grants, callbacks, isAuthenticatedOwnerRun,
        traceScope({ context }: { context: CallContext }) {
            const owned = ownerRun({ context, runId: context.runId ?? '' });
            if (!owned.ok || !owned.value.trace) return;
            return owned.value.trace;
        },
        modelTrace: ({ runId }: { runId: string }) => runs.get(runId)?.failure.modelTrace,
        /** The running agent's OS pid, or null before start and after stop. */
        pid(_input: Record<string, never>): number | null { return stopping ? null : child?.pid ?? null; },
        inventory(input: { refresh?: boolean; providerEnv?: Record<string, string[]>; preferredRuntimeId?: string }) {
            return client && available ? client.inventory(input) : Promise.resolve(failure<import('@open-marketing/contracts').CliInventory>({ code: 'unavailable', message: 'Agent inventory unavailable', retryable: true }));
        },
        async closeLiveChat({ context, conversationId }: { context: CallContext; conversationId: string }): Promise<Outcome<void>> {
            if (!client || !available) return { ok: true, value: undefined };
            const closed = await client.closeLiveChat({ chatId: conversationId, principalId: context.scope.ownerId,
                correlationId: context.correlationId, traceId: context.traceId });
            return closed.ok ? { ok: true, value: undefined } : closed;
        },
        /** Recheck current run authority at every tool dispatch and owner continuation. */
        authorize(input: { context: CallContext }): Outcome<void> {
            const current = authorizedToolRun(input);
            return current.ok ? { ok: true, value: undefined } : current;
        },
        toolConversation(input: { context: CallContext }): Outcome<string> {
            const current = authorizedToolRun(input);
            return current.ok ? { ok: true, value: current.value.grant.conversationId } : current;
        },
        async start(input: { serverUrl: string }): Promise<Outcome<void>> {
            if (child || stopping) return failure({ code: 'conflict', message: 'Sandbox agent lifecycle already started' });
            const launched = await required.effects.launch({ ...input, instanceId, controlToken, grantKey, exited: () => { void lost(); }, cliDiagnostic });
            if (!launched.ok) return launched;
            child = launched.value;
            client = (required.control ?? createAgentControlClient)({ baseUrl: child.origin, token: controlToken, runtime: required.effects.runtime, observer: required.observer });
            const health = await client.health();
            if (!health.ok) { await child.stop({}); return health; }
            available = true;
            return { ok: true, value: undefined };
        },
        stop(_input: Record<string, never>): Promise<Outcome<void>> {
            stopping ??= (async () => { await lost(); const result = child ? await child.stop({}) : { ok: true as const, value: undefined }; runs.clear(); tokens.clear(); return result; })();
            return stopping;
        },
    };
}

/** The fault that has to happen inside the agent process. `OM_FAULT=agent.runStop:unavailable` makes every
 * local CLI run stop, in development and test only, so that error state can be shown without a real outage.
 * @example agentFault({ env: { NODE_ENV: 'development', OM_FAULT: 'agent.runStop:unavailable' } }) // 'run-stop'
 */
export function agentFault(required: { env: Readonly<Record<string, string | undefined>> }): 'run-stop' | undefined {
    const { NODE_ENV: mode, OM_FAULT: faults } = required.env;
    if (mode !== 'development' && mode !== 'test') return undefined;
    return faults?.split(',').some(entry => entry.trim().startsWith('agent.runStop:')) ? 'run-stop' : undefined;
}

/** Project injected host identity through the same schema used by the agent composition. */
export function agentHostEnvironment(required: { env: Readonly<Record<string, string | undefined>> }): import('@open-marketing/contracts').CliHostEnvironment {
 return cliHostEnvironmentSchema.parse(Object.fromEntries(Object.keys(cliHostEnvironmentSchema.shape).map(key => [key, required.env[key]])));
}

/** Windows system variables a Node child needs to start: without SystemRoot, Winsock cannot load and the agent
 * cannot listen; TEMP/TMP and the per-user folders keep tmpdir() and homedir() working. None carries a credential.
 * Other platforms get nothing, so the POSIX child environment stays the strict projection above.
 * @example windowsRuntimeEnvironment({ env: { SystemRoot: 'C:\\Windows' }, platform: 'win32' }) // { SystemRoot: 'C:\\Windows' }
 */
export function windowsRuntimeEnvironment(required: { env: Readonly<Record<string, string | undefined>>; platform: NodeJS.Platform }): Record<string, string> {
 if (required.platform !== 'win32') return {};
 return Object.fromEntries(windowsRuntimeKeys.flatMap(key => {
  const value = required.env[key];
  return value && /^[^\0\r\n]{1,32768}$/.test(value) ? [[key, value]] : [];
 }));
}
const windowsRuntimeKeys = ['SystemRoot', 'windir', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'PATHEXT', 'COMSPEC'] as const;

/** Operator opt-in for terminal/self-hosted servers: `OM_CLI_PROVIDER_ENV` lists env NAMES (max 16, each passing the shared
 * credential-name predicate; invalid entries are ignored) whose values are copied from the injected host environment into the
 * agent child, beside the strict projection above. Default empty copies nothing. Desktop users rely on the login shell instead.
 * @example agentProviderEnvironment({ env: { OM_CLI_PROVIDER_ENV: 'SUBQ_API_KEY', SUBQ_API_KEY: 'k' } }) // { SUBQ_API_KEY: 'k' }
 */
export function agentProviderEnvironment(required: { env: Readonly<Record<string, string | undefined>> }): Record<string, string> {
 const names = (required.env.OM_CLI_PROVIDER_ENV ?? '').split(',').map(name => name.trim()).filter(name => cliProviderEnvAllowed({ name }));
 const pairs = [...new Set(names)].slice(0, 16).map(name => [name, cliProviderEnvValue({ value: required.env[name] })] as const);
 return Object.fromEntries(pairs.filter((pair): pair is readonly [string, string] => pair[1] !== undefined));
}
