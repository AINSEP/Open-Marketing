import type { ObserverPort } from '@open-marketing/contracts';
import { createAgentCrashRecorder } from '../src/composition/crash-channel.js';
import { agentScratchRoot } from '../src/composition/diagnostic-files.js';
/** Written-only I4 process/authority/CLI coverage. Build agent/features before execution. */
import { expect, it, describe, vi } from 'vitest';
import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { removeStateRoot } from './state-root.js';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { CallContext, ClockPort, Outcome, RunEvent, StartRunRequest } from '@open-marketing/contracts';
import { startRunSchema, parseBoundary } from '@open-marketing/contracts';
import { createLocalAgent, createNodeAgentEffects, agentHostEnvironment, agentProviderEnvironment, windowsRuntimeEnvironment, agentFault, type AgentEffects } from '../src/composition/agent.js';
import { bootFailureCause, bootServer } from '../src/composition/index.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { createNodeHttpListener } from '../src/inbound/http.js';
import { handleOmRequest } from '../src/inbound/om.js';
import { handleOwnerRequest, type OwnerServices } from '../src/inbound/owner.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import { loadCliEnvironment } from '../src/composition/cli.js';
import { handleModelRequest } from '../src/inbound/model.js';
import { runOmCli, type CliRuntime } from '../src/cli/index.js';
import { routes, type HttpRuntime } from '../src/cli/http.js';
import type { AssistantRuns } from '../src/runs.js';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const sandboxText = 'Sandbox response: OM agent subprocess is connected. No model or business action was executed.';

it('reports an agent process exit before readiness', async () => {
    const emptyRoot = await fs.mkdtemp(join(tmpdir(), 'om-agent-missing-entry-'));
    const effects = createNodeAgentEffects({ projectRoot: emptyRoot, stateRoot: join(emptyRoot, 'state'), ids: { next: () => randomUUID() } });
    try {
        const result = await effects.launch({ serverUrl: 'http://127.0.0.1:31000', instanceId: 'fixture',
            controlToken: 'fixture-control', grantKey: 'fixture-grant', exited() {} });
        expect(result).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringMatching(/exited before readiness/) } });
    } finally { await fs.rmdir(emptyRoot); }
});

it('records a ready child’s unexpected exit locally and leaves the report alone on an orderly stop', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'agent-exit-record-'));
    const stateRoot = join(directory, 'state');
    const scratch = await agentScratchRoot({ stateRoot });
    const entry = join(directory, 'apps/agent/dist/composition');
    const release = join(directory, 'allow-exit');
    const report = join(stateRoot, 'agent-crash.json');
    const recorder = createAgentCrashRecorder({ stateRoot, clock: { now: () => 1000 } });
    const effects = createNodeAgentEffects({ projectRoot: directory, stateRoot, ids: { next: randomUUID }, recordCrash: recorder });
    const input = { serverUrl: 'http://127.0.0.1:31000', instanceId: 'fixture', controlToken: 'fixture-control', grantKey: 'fixture-grant' };
    let child: Awaited<ReturnType<typeof effects.launch>> | undefined;
    try {
        await fs.mkdir(entry, { recursive: true });
        await fs.writeFile(join(entry, 'serve.js'), `
            const { existsSync } = require('node:fs');
            console.log('OM_AGENT_READY ' + JSON.stringify({ origin: 'http://127.0.0.1:31000', pid: process.pid }));
            setInterval(() => { if (existsSync(${JSON.stringify(release)})) process.exit(17); }, 20);
        `);
        const exited = Promise.withResolvers<void>();
        child = await effects.launch({ ...input, exited: () => exited.resolve() });
        if (!child.ok) throw new Error(child.error.message);
        await fs.writeFile(release, '');
        await exited.promise;
        const saved = JSON.parse(await fs.readFile(report, 'utf8'));
        expect(saved).toEqual({ at: 1000, reason: 'nonzero-exit', exitCode: 17 });
        expect(await child.value.stop({})).toMatchObject({ ok: true });
        await fs.unlink(release);
        child = await effects.launch({ ...input, exited() {} });
        if (!child.ok) throw new Error(child.error.message);
        expect(await child.value.stop({})).toMatchObject({ ok: true });
        expect(JSON.parse(await fs.readFile(report, 'utf8'))).toEqual(saved);
    } finally {
        if (child?.ok) await child.value.stop({});
        await removeStateRoot({ path: directory });
        await fs.rm(scratch, { recursive: true, force: true });
    }
});

it('accepts agent readiness after a slow cold start', async () => {
    const slowRoot = await fs.mkdtemp(join(tmpdir(), 'om-agent-slow-entry-'));
    const stateRoot = join(slowRoot, 'profile state');
    const effects = createNodeAgentEffects({ projectRoot: slowRoot, stateRoot, ids: { next: () => randomUUID() } });
    try {
        const entry = join(slowRoot, 'apps/agent/dist/composition');
        await fs.mkdir(entry, { recursive: true });
        await fs.writeFile(join(entry, 'serve.js'), `
            if (process.env.OM_AGENT_CODEX_STORE !== ${JSON.stringify(join(stateRoot, 'codex-state'))}) process.exit(1);
            setTimeout(() => {
                console.log('OM_AGENT_READY ' + JSON.stringify({ origin: 'http://127.0.0.1:31000', pid: process.pid }));
                setInterval(() => {}, 1000);
            }, 7760);
        `);
        const result = await effects.launch({ serverUrl: 'http://127.0.0.1:31000', instanceId: 'fixture',
            controlToken: 'fixture-control', grantKey: 'fixture-grant', exited() {} });
        if (result.ok) expect(await result.value.stop({})).toEqual({ ok: true, value: undefined });
        expect(result).toMatchObject({ ok: true, value: { origin: 'http://127.0.0.1:31000', pid: expect.any(Number) } });
    } finally { await fs.rm(slowRoot, { recursive: true, force: true }); }
});

function value<T>(required: { result: Outcome<T> }): T {
    if (!required.result.ok) throw new Error(required.result.error.message);
    return required.result.value;
}

function deadline(required: { timeoutMs: number }) {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), required.timeoutMs);
    return { signal: controller.signal, dispose: () => clearTimeout(timer) };
}

it('distinguishes agent exit, invalid readiness and timeout without publishing child output', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'om-agent-readiness-'));
    const directory = join(root, 'apps/agent/dist/composition');
    try {
        await fs.mkdir(directory, { recursive: true });
        const effects = createNodeAgentEffects({ projectRoot: root, stateRoot: join(root, 'state'), ids: { next: randomUUID } });
        const cases = [
            { code: "process.stderr.write('private-fixture-value'); process.exitCode = 7;", message: /exited before readiness.*7/ },
            { code: "console.log('private-fixture-value'); setInterval(() => {}, 1000);", message: /invalid readiness record/ },
            { code: 'setInterval(() => {}, 1000);', message: /readiness timed out/ },
        ];
        for (const { code, message } of cases) {
            await fs.writeFile(join(directory, 'serve.js'), code);
            const result = await effects.launch({ serverUrl: 'http://127.0.0.1:1', instanceId: 'fixture-agent',
                controlToken: 'fixture-control', grantKey: 'fixture-key', exited() {} });
            if (result.ok) await result.value.stop({});
            expect(result).toMatchObject({ ok: false, error: { message: expect.stringMatching(message) } });
            expect(JSON.stringify(result)).not.toContain('private-fixture-value');
        }
    } finally { await removeStateRoot({ path: root }); }
}, 20000);

/** Concrete memory child double for ONE shared supervisor contract suite. Only OM callbacks
 * are possible; the cancellation controller also blocks late publications after owner revocation.
 */
function memoryEffects(required: { ids: HttpRuntime['ids'] }): AgentEffects {
    const states = new Map<string, { request: StartRunRequest; events: RunEvent[]; controller: AbortController; work: Promise<void> }>();
    let launch: Parameters<AgentEffects['launch']>[0];
    async function execute(input: { request: StartRunRequest; events: RunEvent[]; controller: AbortController }) {
        const request = input.request;
        const authorization = 'Bearer ' + createHmac('sha256', launch.grantKey).update(request.grant.grantId).digest('hex');
        const headers = { authorization, 'content-type': 'application/json' };
        const prefix = launch.serverUrl + '/api/agent/v1/runs/' + request.runId;
        async function publish(eventInput: { kind: RunEvent['kind']; payload: RunEvent['payload'] }) {
            const event: RunEvent = { protocolVersion: 1, eventId: required.ids.next({}), runId: request.runId, sequence: input.events.length + 1,
                correlationId: request.context.correlationId, traceId: request.context.traceId, ...eventInput };
            input.events.push(event);
            const response = await fetch(prefix + '/events', { method: 'POST', headers, body: JSON.stringify(event), signal: input.controller.signal });
            if (!response.ok) throw new Error('Fixture callback denied');
            await response.body?.cancel();
        }
        try {
            await publish({ kind: 'started', payload: {} });
            const response = await fetch(prefix + '/context', { headers, signal: input.controller.signal });
            await response.body?.cancel();
            if (!response.ok || input.controller.signal.aborted) return;
            await publish({ kind: 'delta', payload: { text: sandboxText } }); await publish({ kind: 'ended', payload: {} });
        } catch { /* A deliberately aborted double has no later success event. */ }
    }
    const memoryFetch: typeof fetch = async (urlInput, options) => {
        const url = new URL(String(urlInput));
        let result: unknown;
        if (url.pathname === '/internal/v1/health') result = { ok: true, value: { protocolVersion: 1, ready: true, runtime: 'available' } };
        else if (url.pathname === '/internal/v1/runs') {
            const request = value({ result: parseBoundary({ schema: startRunSchema, input: JSON.parse(String(options?.body)) as unknown }) });
            const events: RunEvent[] = [];
            const state = { request, events, controller: new AbortController(), work: Promise.resolve() };
            states.set(request.runId, state); state.work = execute(state);
            result = { ok: true, value: { runId: request.runId, status: 'pending' } };
        } else {
            const runId = decodeURIComponent(url.pathname.split('/')[4]); const state = states.get(runId);
            if (!state) throw new Error('Unknown fixture run');
            if (url.pathname.endsWith('/cancel')) { state.controller.abort(); result = { ok: true, value: { runId, status: 'cancelled' } }; }
            else result = { ok: true, value: state.events.filter(event => event.sequence > Number(url.searchParams.get('after'))) };
        }
        return Response.json(result);
    };
    return { runtime: { fetch: memoryFetch, ids: required.ids, env: {}, deadline: { create: deadline } }, async launch(input) {
        launch = input;
        return { ok: true, value: { origin: 'http://127.0.0.1:31000', pid: 1234, async stop() {
            for (const state of states.values()) state.controller.abort();
            await Promise.all([...states.values()].map(state => state.work)); states.clear(); input.exited();
            return { ok: true, value: undefined };
        } } };
    } };
}

/** Real server callback transport, injected time, and either a real child or memory child. */
async function processFixture(required: { adapter: 'memory' | 'process'; beforeControlStart?(): Promise<void>; onRevoked?(): Promise<void> }) {
    const ids = { next: () => randomUUID() };
    let now = Date.now();
    const clock: ClockPort = { now: () => now };
    const context: CallContext = { scope: { ownerId: randomUUID(), workspaceId: randomUUID() }, principal: { kind: 'owner', ownerId: 'fixture-owner' }, correlationId: 'correlation', traceId: 'trace' };
    let launchInput!: Parameters<AgentEffects['launch']>[0];
    let pid = 0;
    const requests: StartRunRequest[] = [];
    const effects = required.adapter === 'process'
        ? createNodeAgentEffects({ projectRoot, stateRoot: join(tmpdir(), 'om-agent-state-' + randomUUID()), ids })
        : memoryEffects({ ids });
    const controlPaths: string[] = [];
    const runtime: HttpRuntime = { ...effects.runtime, async fetch(url, options) {
        const path = new URL(String(url)).pathname;
        controlPaths.push(path);
        if (path === '/internal/v1/runs') {
            requests.push(value({ result: parseBoundary({ schema: startRunSchema, input: JSON.parse(String(options?.body)) as unknown }) }));
            await required.beforeControlStart?.();
        }
        return effects.runtime.fetch(url, options);
    } };
    const agent = createLocalAgent({ effects: { ...effects, runtime, async launch(input) { launchInput = input; const result = await effects.launch(input); if (result.ok) pid = result.value.pid; return result; } },
        clock, ids, observer: { observe() {} }, randomToken: () => randomBytes(32).toString('hex'), onRevoked: required.onRevoked });
    const { promise: entered, resolve: enter } = Promise.withResolvers<void>();
    const { promise: blocked, resolve: release } = Promise.withResolvers<void>();
    const listener = createNodeHttpListener({ host: '127.0.0.1', port: 0, ids, observer: { observe() {} }, effects: createNodeBootIo({ projectRoot, studioRoot: '', ready() {} }) });
    value({ result: await listener.start({ handle: request => handleOmRequest({ request, grants: agent.grants, clock,
        callbacks: { record: agent.callbacks.record, async context(input) { enter(); await blocked; return agent.callbacks.context(input); } } }) }) });
    const origin = listener.origin({})!;
    const started = await agent.start({ serverUrl: origin });
    if (!started.ok) { release(); await agent.stop({}); await listener.stop({}); throw new Error(started.error.message); }
    return { agent, context, entered, release, origin, pid, requests, controlPaths,
        async disconnectServer() { const closing = listener.stop({}); release(); await closing; },
        advance(input: { now: number }) { now = input.now; },
        grantToken(input: { grantId: string }) { return 'Bearer ' + createHmac('sha256', launchInput.grantKey).update(input.grantId).digest('hex'); },
        credentials: () => launchInput,
        async close() { release(); await agent.stop({}); await listener.stop({}); },
    };
}

it.each(['poll', 'cancel', 'rejected'] as const)('returns the owner run receipt before agent acknowledgement (%s)', async action => {
    const gate = Promise.withResolvers<void>();
    const f = await processFixture({ adapter: 'memory', async beforeControlStart() {
        await gate.promise;
        if (action === 'rejected') throw new Error('Fixture control transport failed');
    } });
    const fallback = setTimeout(gate.resolve, 1200);
    const began = performance.now();
    const request = handleOwnerRequest({ context: f.context, services: { runs: f.agent.owner } as OwnerServices,
        request: { method: 'POST', path: '/api/runs', body: { prompt: 'Fixture prompt' } } });
    try {
        const response = await request;
        const elapsed = Math.round(performance.now() - began);
        console.info('speed-1208 POST /api/runs (%s) %d ms', action, elapsed);
        expect(f.requests).toHaveLength(1);
        const runId = f.requests[0].runId;
        expect(response).toMatchObject({ status: 200, body: { value: { runId, status: 'pending' } } });
        expect(elapsed).toBeLessThan(1000);
        await checkPendingRun({ f, runId, action });
        gate.resolve();
        await checkAcknowledgedRun({ f, runId, action });
    } finally { clearTimeout(fallback); gate.resolve(); await request; await f.close(); }
});

type ControlCase = { f: Awaited<ReturnType<typeof processFixture>>; runId: string; action: 'poll' | 'cancel' | 'rejected' };

async function checkPendingRun({ f, runId, action }: ControlCase) {
    const input = { context: f.context, runId };
    if (action === 'cancel') expect(await f.agent.owner.cancel(input)).toEqual({ ok: true, value: { runId, status: 'cancelled' } });
    else expect(await f.agent.owner.events({ ...input, after: 0 })).toMatchObject({ ok: true, value: { status: 'running', events: [] } });
    expect(f.controlPaths).not.toContain('/internal/v1/runs/' + runId + '/events');
    expect(f.controlPaths).not.toContain('/internal/v1/runs/' + runId + '/cancel');
}

async function checkAcknowledgedRun({ f, runId, action }: ControlCase) {
    if (action === 'poll') { await f.entered; return; }
    if (action === 'cancel') { await vi.waitFor(() => expect(f.controlPaths).toContain('/internal/v1/runs/' + runId + '/cancel')); return; }
    await vi.waitFor(async () => expect(await f.agent.owner.events({ context: f.context, runId, after: 0 }))
        .toMatchObject({ ok: true, value: { status: 'interrupted', events: [expect.objectContaining({ kind: 'error' })] } }));
}

/** ONE AgentEffects/supervisor suite for native process and memory double. */
for (const adapter of ['memory', 'process'] as const) describe('local agent supervisor / ' + adapter, () => {
    it('scopes grants, rejects replays with changed payloads and revokes immediately on cancellation', async () => {
        const f = await processFixture({ adapter });
        try {
            const receipt = value({ result: await f.agent.owner.start({ context: f.context, prompt: 'fixture prompt' }) }); await f.entered;
            const page = value({ result: await f.agent.owner.events({ context: f.context, runId: receipt.runId, after: 0 }) });
            expect(page.status).toBe('running'); expect(page.events.map(event => event.kind)).toEqual(['started']);
            const startedEvent = page.events[0];
            const control = f.credentials();
            const authorization = f.grantToken({ grantId: f.requests[0].grant.grantId });
            const callback = f.origin + '/api/agent/v1/runs/' + receipt.runId + '/events';
            const headers = { authorization, 'content-type': 'application/json' };
            expect((await fetch(callback, { method: 'POST', headers, body: JSON.stringify(startedEvent) })).status).toBe(200);
            expect((await fetch(callback, { method: 'POST', headers, body: JSON.stringify({ ...startedEvent, sequence: 2, kind: 'delta', payload: { text: sandboxText } }) })).status).toBe(409);
            expect((await fetch(callback, { method: 'POST', headers, body: JSON.stringify({ ...startedEvent, eventId: 'different', sequence: 2, kind: 'ended' }) })).status).toBe(409);
            expect((await fetch(f.origin + '/api/agent/v1/runs/foreign/events', { method: 'POST', headers, body: '{}' })).status).toBe(403);
            for (const path of ['/api/agent/v1/mcp', '/api/agent/v1/model/generate', '/api/runs', '/api/safety/approvals/card/answer']) {
                expect((await fetch(f.origin + path, { method: 'POST', headers, body: '{}' })).status).toBe(403);
            }
            expect(control.instanceId).not.toBe(f.context.scope.ownerId);
            const wrongToken = await fetch(f.origin + '/api/agent/v1/runs/' + receipt.runId + '/context', { headers: { authorization: 'Bearer ' + control.controlToken } });
            expect(wrongToken.status).toBe(401);
            const foreign = await f.agent.owner.events({ context: { ...f.context, scope: { ...f.context.scope, workspaceId: randomUUID() } }, runId: receipt.runId, after: 0 });
            expect(foreign).toMatchObject({ ok: false, error: { code: 'forbidden' } });
            expect(value({ result: await f.agent.owner.cancel({ context: f.context, runId: receipt.runId }) })).toEqual({ runId: receipt.runId, status: 'cancelled' });
            expect((await fetch(callback, { method: 'POST', headers, body: JSON.stringify(startedEvent) })).status).toBe(403);
            f.release();
            const cancelled = value({ result: await f.agent.owner.events({ context: f.context, runId: receipt.runId, after: 0 }) });
            expect(cancelled.status).toBe('cancelled'); expect(cancelled.events.map(event => event.kind)).toEqual(['started', 'cancelled']);
            expect(value({ result: await f.agent.owner.cancel({ context: f.context, runId: receipt.runId }) }).status).toBe('cancelled');
            expect(startedEvent.sequence).toBe(1);
        } finally { await f.close(); }
    });
    it('expires scoped authority while context is blocked and shows interruption instead of success', async () => {
        const f = await processFixture({ adapter });
        try {
            const receipt = value({ result: await f.agent.owner.start({ context: f.context, prompt: 'fixture prompt' }) }); await f.entered;
            const authorization = f.grantToken({ grantId: f.requests[0].grant.grantId });
            f.advance({ now: f.requests[0].grant.expiresAt });
            const callback = await fetch(f.origin + '/api/agent/v1/runs/' + receipt.runId + '/events', { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: '{}' });
            expect(callback.status).toBe(403);
            expect(value({ result: await f.agent.owner.events({ context: f.context, runId: receipt.runId, after: 0 }) }).status).toBe('interrupted');
            expect((await f.agent.callbacks.context({ grant: f.requests[0].grant })).ok).toBe(false);
        } finally { await f.close(); }
    });
});

it('a server callback outage is recovered as an error through real authenticated child polling', async () => {
    const f = await processFixture({ adapter: 'process' });
    try {
        const receipt = value({ result: await f.agent.owner.start({ context: f.context, prompt: 'fixture prompt' }) }); await f.entered;
        await f.disconnectServer();
        let page = value({ result: await f.agent.owner.events({ context: f.context, runId: receipt.runId, after: 0 }) });
        for (let attempt = 0; attempt < 100 && page.status === 'running'; attempt++) {
            await new Promise<void>(resolve => setTimeout(resolve, 20));
            page = value({ result: await f.agent.owner.events({ context: f.context, runId: receipt.runId, after: 0 }) });
        }
        expect(page.status).toBe('interrupted'); expect(page.events.some(event => event.kind === 'ended')).toBe(false);
    } finally { await f.close(); }
});

it('CLI interruption cancels exactly once; malformed/foreign events print no partial transcript', async () => {
    const controller = new AbortController(); const paths: string[] = []; const output: string[] = [];
    const runtime: CliRuntime = { env: { OM_SERVER_URL: 'http://127.0.0.1:31000', OM_OWNER_TOKEN: 'fixture-owner' }, ids: { next: () => 'trace' }, clock: { now: () => 1000 },
        deadline: { create: deadline }, signal: controller.signal, confirm: async () => false, readPrompt: async function* () {},
        stdout: { write: ({ text }) => { output.push(text); } }, stderr: { write() {} }, async fetch(url) {
            const path = new URL(String(url)).pathname; paths.push(path);
            if (path === '/api/runs') { controller.abort(); return Response.json({ ok: true, value: { runId: 'run', status: 'pending' } }); }
            return Response.json({ ok: true, value: { runId: 'run', status: 'cancelled' } });
        } };
    expect(await runOmCli({ argv: ['ask', 'fixture prompt'], runtime })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(paths).toEqual(['/api/runs', '/api/runs/run/cancel']);
    output.length = 0;
    const foreign: CliRuntime = { ...runtime, signal: undefined, async fetch(url) {
        if (new URL(String(url)).pathname === '/api/runs') return Response.json({ ok: true, value: { runId: 'run', status: 'pending' } });
        return Response.json({ ok: true, value: { runId: 'run', status: 'completed', events: [
            { protocolVersion: 1, eventId: 'a', runId: 'other', sequence: 1, kind: 'delta', correlationId: 'trace', traceId: 'trace', payload: { text: 'should-not-print' } },
        ] } });
    } };
    expect(await runOmCli({ argv: ['ask', 'fixture prompt'], runtime: foreign })).toMatchObject({ ok: false, error: { code: 'protocol_mismatch' } });
    expect(output.join('')).not.toContain('should-not-print');
});

it('a killed real child interrupts its runs, is replaced after backoff, and the replacement can run', async () => {
    const f = await processFixture({ adapter: 'process' });
    let replacementPid: number | null = null;
    try {
        expect(f.pid).not.toBe(process.pid); expect(f.pid).toBeGreaterThan(0);
        const receipt = value({ result: await f.agent.owner.start({ context: f.context, prompt: 'fixture prompt' }) }); await f.entered;
        process.kill(f.pid, 'SIGKILL');
        // The run receipt now acknowledges admission before the child RPC. Wait for the
        // observed process exit before asserting a new admission is refused.
        await vi.waitFor(() => expect(() => process.kill(f.pid, 0)).toThrow());
        const page = value({ result: await f.agent.owner.events({ context: f.context, runId: receipt.runId, after: 0 }) });
        expect(page.status).toBe('interrupted'); expect(page.events.some(event => event.kind === 'ended')).toBe(false);
        expect((await f.agent.owner.start({ context: f.context, prompt: 'again' })).ok).toBe(false);
        const terminal = page.events.at(-1)!;
        expect(terminal).toMatchObject({ kind: 'error', payload: { category: 'helper_stopped' } });
        const terminalPage = await handleOwnerRequest({ context: f.context, services: { runs: f.agent.owner } as OwnerServices,
            request: { method: 'GET', path: '/api/runs/' + receipt.runId + '/events', query: { after: String(terminal.sequence - 1) } } });
        expect(terminalPage.status).toBe(200);
        expect(terminalPage.body).toEqual({ ok: true, value: { ...page, events: [{ ...terminal, payload: { code: 'unavailable' } }] } });
        const dead = f.credentials();
        await vi.waitFor(() => expect(f.agent.state({})).toBe('running'), { timeout: 15_000 });
        replacementPid = f.agent.pid({});
        expect(replacementPid).toBeGreaterThan(0);
        expect(replacementPid).not.toBe(f.pid);
        expect(f.credentials().controlToken).not.toBe(dead.controlToken);
        expect(f.credentials().grantKey).not.toBe(dead.grantKey);
        expect(f.requests).toHaveLength(1);
        f.release();
        const next = value({ result: await f.agent.owner.start({ context: f.context, prompt: 'new run' }) });
        await vi.waitFor(async () => expect(await f.agent.owner.events({ context: f.context, runId: next.runId, after: 0 }))
            .toMatchObject({ ok: true, value: { status: 'completed' } }));
    } finally { await f.close(); }
    expect(() => process.kill(f.pid, 0)).toThrow();
    if (replacementPid !== null) expect(() => process.kill(replacementPid, 0)).toThrow();
});

it('boot wires a real child, HTTP owner routes and om ask prompt-file polling; JSON remains one receipt', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-i4-'));
    const studioRoot = join(directory, 'studio'); const stateRoot = join(directory, 'state');
    await fs.mkdir(studioRoot); await fs.writeFile(join(studioRoot, 'index.html'), '<title>OM I4 fixture</title>');
    const promptPath = join(directory, 'prompt.txt'); await fs.writeFile(promptPath, 'fixture-sensitive-prompt');
    const clock: ClockPort = { now: () => Date.now() }; const ids = { next: () => randomUUID() };
    const result = await bootServer({ env: { OM_STATE_ROOT: stateRoot }, clock, ids, observer: { observe() {} }, io: createNodeBootIo({ projectRoot, studioRoot, ready() {} }) });
    try {
        const boot = value({ result }); const origin = new URL(boot.studioUrl).origin;
        const owner = value({ result: await readLocalOwner({ fs, stateRoot }) });
        const env = value({ result: await loadCliEnvironment({ env: { OM_STATE_ROOT: stateRoot }, fs, home: directory }) });
        const output: string[] = []; const errors: string[] = [];
        const runtime: CliRuntime = { env, ids, clock, fetch, deadline: { create: deadline }, confirm: async () => false,
            stdout: { write: ({ text }) => { output.push(text); } }, stderr: { write: ({ text }) => { errors.push(text); } },
            async *readPrompt({ path }) { yield await fs.readFile(path); } };
        value({ result: await runOmCli({ argv: ['ask', '--prompt-file', promptPath], runtime }) });
        expect(output.join('')).toMatch(/^\[Sandbox run [^\]\n]+\]\n\[Run\] started\nSandbox response: [^\n]+executed\.\n\[Run\] ended\n$/);
        expect(output.join('')).not.toContain('fixture-sensitive-prompt'); expect(errors).toEqual([]);
        output.length = 0;
        value({ result: await runOmCli({ argv: ['ask', '--prompt-file', promptPath, '--json'], runtime }) });
        expect(output).toHaveLength(1);
        const receipt = JSON.parse(output[0]); expect(routes.ask.schema.safeParse(receipt.value).success).toBe(true);
        const headers = { authorization: 'Bearer ' + owner.token, 'content-type': 'application/json' };
        expect((await fetch(origin + '/api/runs', { method: 'POST', headers, body: JSON.stringify({ prompt: 'fixture', workspaceId: 'foreign' }) })).status).toBe(400);
        expect((await fetch(origin + '/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{malformed' })).status).toBe(400);
        expect((await fetch(origin + '/api/runs/' + receipt.value.runId + '/events?after=-1', { headers })).status).toBe(400);
        expect((await fetch(origin + '/api/runs/' + receipt.value.runId + '/navigation', { method: 'POST', headers, body: '{}' })).status).toBe(403);
        expect((await fetch(origin + '/api/agent/v1/mcp', { method: 'POST', headers, body: '{}' })).status).toBe(401);
    } finally { if (result.ok) await result.value.stop({}); await removeStateRoot({ path: directory }); }
});

it('projects injected host PATH/HOME/USER and real login directories while stripping every OM/vendor secret', () => {
 const env = { PATH: '/owner/bin:/usr/bin', HOME: '/owner/home', USER: 'owner', CLAUDE_CONFIG_DIR: '/owner/login-identity', CODEX_HOME: '/owner/codex-login',
  OM_OWNER_TOKEN: 'owner-secret', OM_AGENT_CONTROL_TOKEN: 'control-secret', OM_AGENT_GRANT_KEY: 'grant-secret', OM_CREDENTIAL_KEY: 'vault-secret',
  OPENAI_API_KEY: 'server-openai', ANTHROPIC_API_KEY: 'server-anthropic', GOOGLE_API_KEY: 'server-google', DATABASE_URL: 'private-db', NODE_OPTIONS: '--require unsafe', CODEX_SANDBOX_MODE: 'danger-full-access' };
 expect(agentHostEnvironment({ env })).toEqual({ PATH: env.PATH, HOME: env.HOME, USER: env.USER, CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR, CODEX_HOME: env.CODEX_HOME });
 expect(() => agentHostEnvironment({ env: { ...env, PATH: '/bin\nunsafe' } })).toThrow();
});

it('accepts Windows drive and UNC login directories and still rejects relative or multi-line ones', () => {
 const env = { PATH: 'C:\\Windows\\system32;C:\\Windows', HOME: 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\om-smoke-home', USER: 'runner',
  CODEX_HOME: '\\\\server\\share\\codex', CLAUDE_CONFIG_DIR: 'D:/owner/claude' };
 expect(agentHostEnvironment({ env })).toEqual(env);
 expect(() => agentHostEnvironment({ env: { ...env, HOME: 'Users\\owner' } })).toThrow();
 expect(() => agentHostEnvironment({ env: { ...env, HOME: 'C:owner' } })).toThrow();
 expect(() => agentHostEnvironment({ env: { ...env, HOME: 'C:\\owner\nunsafe' } })).toThrow();
});

it('forwards the Windows system variables a Node child needs only on win32', () => {
 const env = { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows', TEMP: 'C:\\Temp', USERPROFILE: 'C:\\Users\\owner', COMSPEC: 'C:\\Windows\\system32\\cmd.exe',
  OM_OWNER_TOKEN: 'owner-secret', OPENAI_API_KEY: 'server-openai', NODE_OPTIONS: '--require unsafe', TMP: 'C:\\Temp\nunsafe' };
 expect(windowsRuntimeEnvironment({ env, platform: 'win32' })).toEqual({ SystemRoot: env.SystemRoot, windir: env.windir, TEMP: env.TEMP, USERPROFILE: env.USERPROFILE, COMSPEC: env.COMSPEC });
 expect(windowsRuntimeEnvironment({ env, platform: 'darwin' })).toEqual({});
 expect(windowsRuntimeEnvironment({ env, platform: 'linux' })).toEqual({});
});

it('folds a multi-line boot error onto one bounded line', () => {
 const issues = JSON.stringify([{ code: 'invalid_format', path: ['HOME'], message: 'Invalid string' }], null, 2);
 const zod = Object.assign(new Error(issues), { name: 'ZodError' });
 expect(bootFailureCause({ cause: zod })).toBe('ZodError: [ { "code": "invalid_format", "path": [ "HOME" ], "message": "Invalid string" } ]');
 expect(bootFailureCause({ cause: 'x'.repeat(400) })).toHaveLength(300);
});

it('keeps the strict host projection and copies only operator-named, valid provider env names', () => {
 const key = 'fake-subq-key-000';
 const env = { PATH: '/bin', HOME: '/h', USER: 'u', SUBQ_API_KEY: key, OPENAI_API_KEY: 'fake-openai', NODE_OPTIONS: '--x' };
 expect(agentHostEnvironment({ env: { ...env, OM_CLI_PROVIDER_ENV: 'SUBQ_API_KEY' } })).toEqual({ PATH: '/bin', HOME: '/h', USER: 'u' });
 expect(agentProviderEnvironment({ env })).toEqual({});
 expect(agentProviderEnvironment({ env: { ...env, OM_CLI_PROVIDER_ENV: 'SUBQ_API_KEY' } })).toEqual({ SUBQ_API_KEY: key });
 expect(agentProviderEnvironment({ env: { ...env, OM_CLI_PROVIDER_ENV: ' SUBQ_API_KEY ,SUBQ_API_KEY,OPENAI_API_KEY,NODE_OPTIONS,lower_key,MISSING_API_KEY' } })).toEqual({ SUBQ_API_KEY: key });
 expect(agentProviderEnvironment({ env: { OM_CLI_PROVIDER_ENV: 'SUBQ_API_KEY', SUBQ_API_KEY: '  ' } })).toEqual({});
 expect(agentProviderEnvironment({ env: { OM_CLI_PROVIDER_ENV: 'SUBQ_API_KEY', SUBQ_API_KEY: 'a\nb' } })).toEqual({});
 const many = Array.from({ length: 20 }, (_, index) => 'K' + index + '_API_KEY');
 const values = Object.fromEntries(many.map(name => [name, 'fake-' + name]));
 expect(Object.keys(agentProviderEnvironment({ env: { ...values, OM_CLI_PROVIDER_ENV: many.join(',') } }))).toEqual(many.slice(0, 16));
});

it('a spawned agent env lets the host projection win over operator-copied provider names', () => {
 const env = { PATH: '/bin', HOME: '/h', USER: 'u', OM_CLI_PROVIDER_ENV: 'SUBQ_API_KEY,PATH', SUBQ_API_KEY: 'fake-subq-key-000' };
 const effects = createNodeAgentEffects({ projectRoot: tmpdir(), stateRoot: tmpdir(), ids: { next: () => randomUUID() }, hostEnvironment: env });
 expect(effects).toBeDefined();
 expect({ ...agentProviderEnvironment({ env }), ...agentHostEnvironment({ env }) }).toEqual({ SUBQ_API_KEY: 'fake-subq-key-000', PATH: '/bin', HOME: '/h', USER: 'u' });
});

it('om ask labels a saved CLI run and streams it through the existing receipt/event path', async () => {
 const output: string[] = [];
 const events: RunEvent[] = [
  { protocolVersion: 1, runId: 'run', eventId: 'start', sequence: 1, kind: 'started', payload: {}, correlationId: 'trace', traceId: 'trace' },
  { protocolVersion: 1, runId: 'run', eventId: 'text', sequence: 2, kind: 'delta', payload: { text: 'Offline CLI reply' }, correlationId: 'trace', traceId: 'trace' },
  { protocolVersion: 1, runId: 'run', eventId: 'end', sequence: 3, kind: 'ended', payload: {}, correlationId: 'trace', traceId: 'trace' },
 ];
 const runtime: CliRuntime = { env: { OM_SERVER_URL: 'http://127.0.0.1:31000', OM_OWNER_TOKEN: 'fixture-owner' }, ids: { next: () => 'trace' }, clock: { now: () => 1000 },
  deadline: { create: deadline }, confirm: async () => false, readPrompt: async function* () {}, stdout: { write: ({ text }) => output.push(text) }, stderr: { write() {} },
  async fetch(url) { return Response.json({ ok: true, value: new URL(String(url)).pathname === '/api/runs' ? { runId: 'run', status: 'pending', mode: 'cli' } : { runId: 'run', status: 'completed', events } }); },
 };
 expect(await runOmCli({ argv: ['ask', 'offline prompt'], runtime })).toMatchObject({ ok: true });
 expect(output.join('')).toContain('[CLI run run]'); expect(output.join('')).toContain('Offline CLI reply');
});
it('a CLI run has no model-broker authority and cannot read the body or resolve a server-held vendor key', async () => {
 let reads = 0; let credentials = 0; let upstream = 0;
 const scope = { ownerId: 'owner', workspaceId: 'workspace' };
 const response = await handleModelRequest({ clock: { now: () => 1000 }, observer: { observe() {} },
  grants: { verify: async () => ({ ok: true, value: { protocolVersion: 1, grantId: 'grant', agentInstanceId: 'agent', scope, runId: 'run', conversationId: 'chat', capabilities: ['context', 'events', 'tools', 'cli'], expiresAt: 301000, revoked: false, authenticationEpoch: 1000 } }) },
  request: { method: 'POST', path: '/api/agent/v1/model/openai/v1/responses', authorization: 'Bearer run-only', async readBody() { reads++; throw new Error('Must not read'); } },
  credentials: { async resolveProviderKey() { credentials++; throw new Error('Must not resolve'); } },
  upstream: { deadline: () => ({ signal: new AbortController().signal, dispose() {} }), async send() { upstream++; throw new Error('Must not send'); } },
 });
 expect(response.status).toBe(403); expect({ reads, credentials, upstream }).toEqual({ reads: 0, credentials: 0, upstream: 0 });
});

async function verifyPluginEvents({ accepted, started, callback }: { accepted: StartRunRequest; started: RunEvent; callback(input: { event: RunEvent }): Promise<number> }): Promise<RunEvent[]> {
 expect(accepted.excludedAgentPluginIds).toEqual(['blocked']);
 const usage = { type: 'agent_plugins', conversationId: 'chat', state: { decision: null, excluded: [] }, plugins: [{ id: 'plugin', name: 'Guide' }] };
 const snapshot: RunEvent = { ...started, eventId: 'plugin-usage', sequence: 2, kind: 'agent_plugins', payload: usage };
 expect(await callback({ event: { ...snapshot, payload: { ...usage, conversationId: 'foreign' } } })).toBe(409);
 expect(await callback({ event: { ...snapshot, payload: { ...usage, instructions: 'private' } } })).toBe(409);
 expect(await callback({ event: snapshot })).toBe(200);
 expect(await callback({ event: snapshot })).toBe(200);
 expect(await callback({ event: { ...snapshot, payload: { ...usage, plugins: [] } } })).toBe(409);
 return [snapshot];
}

function callbackToolResults({ refused, toolFailure, largeResult }: { refused: RunEvent; toolFailure?: true; largeResult?: true }): RunEvent[] {
 if (largeResult) return [{ ...refused, payload: { type: 'tool_result', operationId: 'operation',
  result: { status: 'completed', output: { text: 'x'.repeat(200_000) } } } }];
 return toolFailure ? [refused] : [];
}

const nativeUsage = { inputTokens: 91, outputTokens: 12 };
it.each<{
 name: string; mode: 'sandbox' | 'model' | 'cli'; kind: 'ended' | 'error'; payload: RunEvent['payload'];
 replay?: true; excludedAgentPluginIds?: string[]; rejectedPayload?: RunEvent['payload']; toolFailure?: true; largeResult?: true;
}>([
 { name: 'native success with usage completes once through callback', mode: 'cli', kind: 'ended', payload: { usage: nativeUsage } },
 { name: 'native success with usage completes once through control replay', mode: 'cli', kind: 'ended', payload: { usage: nativeUsage }, replay: true },
 { name: 'binds live plugin usage to the accepted model conversation and replays it once', mode: 'model', kind: 'ended', payload: {}, excludedAgentPluginIds: ['blocked'] },
 { name: 'binds live plugin usage to the accepted CLI conversation and replays it once', mode: 'cli', kind: 'ended', payload: {}, excludedAgentPluginIds: ['blocked'] },
 { name: 'accepts a file-sized tool result through the native event callback', mode: 'cli', kind: 'ended', payload: {}, largeResult: true },
 { name: 'model success also accepts bounded terminal usage', mode: 'model', kind: 'ended', payload: { usage: nativeUsage } },
 { name: 'a refused OM tool is persisted once through callback', mode: 'model', kind: 'ended', payload: {}, toolFailure: true },
 { name: 'a refused OM tool is persisted once through control replay', mode: 'model', kind: 'ended', payload: {}, toolFailure: true, replay: true },
 { name: 'native success without usage completes', mode: 'cli', kind: 'ended', payload: {} },
 { name: 'native success rejects malformed usage before recording', mode: 'cli', kind: 'ended', payload: {}, rejectedPayload: { usage: { inputTokens: -1 } } },
 { name: 'sandbox success accepts only an empty terminal payload', mode: 'sandbox', kind: 'ended', payload: {}, rejectedPayload: { usage: nativeUsage } },
 { name: 'generic failure with usage stays interrupted', mode: 'model', kind: 'error', payload: { code: 'unavailable', usage: nativeUsage } },
 { name: 'categorized native failure with usage stays interrupted', mode: 'cli', kind: 'error', payload: { code: 'unavailable', category: 'cli_failed', usage: nativeUsage } },
])('$name', async ({ mode, kind, payload, replay, rejectedPayload, toolFailure, largeResult, excludedAgentPluginIds }) => {
 const events: RunEvent[] = []; const controlEvents: RunEvent[] = []; const cursors: number[] = [];
 let accepted!: StartRunRequest;
 let grantKey!: string;
 const clock: ClockPort = { now: () => 1000 };
 const ids = { next: () => randomUUID() };
 const observer = { observe() {} };
 const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
 const persistence: AssistantRuns = {
  start: input => input.launch({ runId: 'run', conversationId: 'chat', mode, expiresAt: 301000 }),
  async record(input) { events.push(input.event); return { ok: true, value: undefined }; },
  async events(input) {
   const terminal = events.at(-1)?.kind;
   const status = terminal === 'ended' ? 'completed' : terminal === 'error' ? 'interrupted' : 'running';
   return { ok: true, value: { runId: input.runId, status, events: events.filter(event => event.sequence > input.after) } };
  },
  async context() { return { ok: true, value: { mode: 'local-sandbox' } }; }, async initialize() { return { ok: true, value: undefined }; },
 };
 const agent = createLocalAgent({ clock, ids, observer, randomToken: () => randomBytes(32).toString('hex'), persistence,
  effects: { async launch(input) { grantKey = input.grantKey; return { ok: true, value: { origin: 'http://127.0.0.1:31000', pid: 1, async stop() { return { ok: true, value: undefined }; } } }; },
   runtime: { ids, env: {}, deadline: { create: deadline }, async fetch(url, options) {
    const path = new URL(String(url));
    if (path.pathname.endsWith('/health')) return Response.json({ ok: true, value: { protocolVersion: 1, ready: true, runtime: 'available' } });
    if (path.pathname.endsWith('/events')) {
     const after = Number(path.searchParams.get('after')); cursors.push(after);
     return Response.json({ ok: true, value: controlEvents.filter(event => event.sequence > after) });
    }
    accepted = JSON.parse(String(options?.body)) as StartRunRequest;
    return Response.json({ ok: true, value: { runId: accepted.runId, status: 'pending' } });
   } },
  },
 });
 const listener = createNodeHttpListener({ host: '127.0.0.1', port: 0, ids, observer, effects: createNodeBootIo({ projectRoot, studioRoot: '', ready() {} }) });
 try {
  value({ result: await listener.start({ handle: request => handleOmRequest({ request, grants: agent.grants, clock, callbacks: agent.callbacks }) }) });
  const origin = listener.origin({})!;
  value({ result: await agent.start({ serverUrl: origin }) });
  expect(value({ result: await agent.owner.start({ context, prompt: 'synthetic stream' }, { excludedAgentPluginIds }) }).mode).toBe(mode);
  expect(accepted.grant.capabilities).toEqual(mode === 'sandbox' ? ['context', 'events'] : ['context', 'events', mode, 'tools']);
  const bearer = accepted.runBearer ?? createHmac('sha256', grantKey).update(accepted.grant.grantId).digest('hex');
  async function callback(input: { event: RunEvent }): Promise<number> {
   const response = await fetch(origin + '/api/agent/v1/runs/run/events', { method: 'POST', body: JSON.stringify(input.event),
    headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' } });
   await response.body?.cancel();
   return response.status;
  }
  async function publish(input: { events: readonly RunEvent[] }): Promise<void> {
   for (const event of input.events) expect(await callback({ event })).toBe(200);
  }
  const started: RunEvent = { protocolVersion: 1, runId: 'run', eventId: 'start', sequence: 1, kind: 'started',
   correlationId: context.correlationId, traceId: context.traceId, payload: {} };
  expect(await callback({ event: started })).toBe(200);
  const usageEvents = excludedAgentPluginIds ? await verifyPluginEvents({ accepted, started, callback }) : [];
  const deltas = (mode === 'sandbox' ? [sandboxText] : ['part-1', 'part-2']).map((text, index): RunEvent =>
   ({ ...started, eventId: 'delta-' + index, sequence: index + 2 + usageEvents.length, kind: 'delta', payload: { text } }));
  const request: RunEvent = { ...started, eventId: 'tool-request', sequence: deltas.length + 2 + usageEvents.length, kind: 'tool_requested',
   payload: { type: 'tool_requested', call: { name: 'fixture_tool', input: {}, operationId: 'operation' } } };
  const freshPrefix = toolFailure || largeResult ? [...deltas, request] : deltas;
  const prefix = [...usageEvents, ...freshPrefix];
  await publish({ events: freshPrefix });
  const refused: RunEvent = { ...started, eventId: 'refused', sequence: prefix.length + 2, kind: 'tool_result',
   payload: { type: 'tool_result', operationId: 'operation', result: { status: 'failed', error: { code: 'forbidden', message: 'OM tool call failed.' } } } };
  const tail = callbackToolResults({ refused, toolFailure, largeResult });
  const terminal: RunEvent = { ...started, eventId: 'terminal', sequence: prefix.length + tail.length + 2, kind, payload };
  if (rejectedPayload !== undefined) expect(await callback({ event: { ...terminal, payload: rejectedPayload } })).toBe(409);
  tail.push(terminal);
  if (replay) controlEvents.push(...tail);
  else await publish({ events: tail });
  const status = kind === 'ended' ? 'completed' : 'interrupted';
  const page = value({ result: await agent.owner.events({ context, runId: 'run', after: 0 }) });
  expect(page.status).toBe(status);
  expect(page.events).toEqual([started, ...prefix, ...tail]);
  expect(await callback({ event: terminal })).toBe(403);
  expect(value({ result: await agent.owner.events({ context, runId: 'run', after: terminal.sequence }) })).toEqual({ runId: 'run', status, events: [] });
  expect(cursors).toEqual(replay ? [prefix.length + 1] : []);
 } finally { await agent.stop({}); await listener.stop({}); }
});

it('records every interrupted run before waiting on cleanup after the runtime exits', async () => {
    const cleanup = Promise.withResolvers<void>();
    const f = await processFixture({ adapter: 'memory', onRevoked: () => cleanup.promise });
    try {
        const first = value({ result: await f.agent.owner.start({ context: f.context, prompt: 'First turn' }) });
        const second = value({ result: await f.agent.owner.start({ context: f.context, prompt: 'Parallel turn' }) });
        f.credentials().exited();
        for (const { runId } of [first, second]) await vi.waitFor(async () => {
            const result = value({ result: await f.agent.owner.events({ context: f.context, runId, after: 0 }) });
            expect(result.status).toBe('interrupted');
            expect(result.events.slice(-1)).toMatchObject([{ kind: 'error', runId, payload: { code: 'unavailable' } }]);
        }, { timeout: 500 });
    } finally { cleanup.resolve(); await f.close(); }
});

it('sends one agent cancellation when two owner Stop requests arrive together', async () => {
    const f = await processFixture({ adapter: 'memory' });
    try {
        const { runId } = value({ result: await f.agent.owner.start({ context: f.context, prompt: 'Fixture turn' }) });
        await f.entered;
        const eventsPath = '/internal/v1/runs/' + runId + '/events';
        await vi.waitFor(async () => {
            await f.agent.owner.events({ context: f.context, runId, after: 0 });
            expect(f.controlPaths).toContain(eventsPath);
        });
        const input = { context: f.context, runId };
        const stopped = { ok: true, value: { runId, status: 'cancelled' } };
        expect(await Promise.all([f.agent.owner.cancel(input), f.agent.owner.cancel(input)])).toEqual([stopped, stopped]);
        expect(f.controlPaths.filter(path => path === '/internal/v1/runs/' + runId + '/cancel')).toHaveLength(1);
        expect(await f.agent.owner.events({ ...input, after: 0 })).toMatchObject({ ok: true, value: {
            status: 'cancelled', events: [{ kind: 'started' }, { kind: 'cancelled' }],
        } });
    } finally { await f.close(); }
});

it('passes the CLI-stop fault to the agent only in development and test', () => {
 const OM_FAULT = 'http.approval:unavailable,agent.runStop:unavailable';
 expect(agentFault({ env: { NODE_ENV: 'development', OM_FAULT } })).toBe('run-stop');
 expect(agentFault({ env: { NODE_ENV: 'production', OM_FAULT } })).toBeUndefined();
 expect(agentFault({ env: { NODE_ENV: 'test', OM_FAULT: 'http.approval:unavailable' } })).toBeUndefined();
});

it('records scratch preparation errors and keeps the launch refusal unchanged', async () => {
    const stateRoot = randomUUID();
    const scratch = await agentScratchRoot({ stateRoot });
    const saved: object[] = [];
    const observer: ObserverPort = { observe(event) { saved.push(event); throw Error('offline'); } };
    const effects = createNodeAgentEffects({ projectRoot, stateRoot, ids: { next: randomUUID }, observer });
    await fs.writeFile(scratch, 'fixture-key', { flag: 'wx' });
    try {
        const result = await effects.launch({ serverUrl: 'http://127.0.0.1:31000', instanceId: 'fixture',
            controlToken: 'fixture-control', grantKey: 'fixture-grant', exited() {} });
        expect(result).toMatchObject({ ok: false, error: { message: 'Sandbox agent launch failed' } });
        expect(saved).toMatchObject([{ operation: 'server.agent.launch', vendorMessage: 'Error EEXIST' }]);
        expect(JSON.stringify(saved)).not.toMatch(/fixture-key|fixture-control|fixture-grant/);
    } finally { await fs.unlink(scratch); }
});
