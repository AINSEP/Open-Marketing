import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { createAgentApp } from '../src/index.js';
import { createAgentHttpListener } from '../src/inbound/http.js';
import type { JiniRuntimePort, ModelClient } from '../src/ports.js';
import { createModelRuntime, type CliTurnRunner } from '../src/runtime/model.js';
import { cliFixture, locked } from './support/cli.js';

const runId = 'run';
const stopRequest = { protocolVersion: 1, runId, reason: 'owner' } as const;
const healthPath = '/internal/v1/health';

function controlFixture(required: { runtimeAvailable?: boolean } = {}) {
    const bearer = 'a'.repeat(64);
    const authorization = 'Bearer ' + bearer;
    const listener = createAgentHttpListener({ createServer, token: bearer });
    const runtimeCall = vi.fn(async () => { throw new Error('Health must not start runtime work'); });
    const app = createAgentApp({ listener, runtime: { startRun: runtimeCall, events: runtimeCall, cancelRun: runtimeCall },
        runtimeAvailable: required.runtimeAvailable, credential: { kind: 'service-control', bearer }, auth: {
            verify: ({ supplied }) => supplied === authorization
                ? { ok: true, value: undefined }
                : { ok: false, error: { code: 'unauthenticated', message: 'Control credential required', retryable: false } },
        } });
    return { app, listener, runtimeCall, authorization };
}

function events(required: { runtime: JiniRuntimePort }) {
    return required.runtime.events({ runId, after: 0, limit: 100 });
}

async function waitForLaunch(required: Pick<Awaited<ReturnType<typeof cliFixture>>, 'entered' | 'ended' | 'runtime'>) {
    await Promise.race([required.entered, required.ended.then(async () => {
        throw new Error('CLI ended before launch: ' + JSON.stringify(await events(required)));
    })]);
}

function runtimeWithCli(required: { client: ModelClient; run: CliTurnRunner['run'] }) {
    let nextId = 0;
    return createModelRuntime({ client: required.client, cli: { run: required.run },
        clock: { now: () => 1000 }, ids: { next: () => 'runtime-test-' + ++nextId } });
}

describe('agent readiness handshake', () => {
    it('requires the control credential for the loopback readiness handshake', async () => {
        const f = controlFixture({ runtimeAvailable: true });
        try {
            expect(f.listener.origin({})).toBeNull();
            expect(await f.app.start({})).toMatchObject({ ok: true });
            const origin = f.listener.origin({});
            expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
            const url = new URL(healthPath, origin!);
            const denied = await fetch(url);
            expect(denied.status).toBe(401);
            expect(await denied.json()).toMatchObject({ ok: false, error: { code: 'unauthenticated' } });
            const ready = await fetch(url, { headers: { authorization: f.authorization } });
            expect(ready.status).toBe(200);
            expect(await ready.json()).toEqual({ ok: true, value: { protocolVersion: 1, ready: true, runtime: 'available' } });
            expect(f.runtimeCall).not.toHaveBeenCalled();
        } finally { await f.app.stop({}); }
        expect(f.listener.origin({})).toBeNull();
    });

    it('reports an unavailable runtime even when its control listener is reachable', async () => {
        const f = controlFixture();
        try {
            expect(await f.app.start({})).toMatchObject({ ok: true });
            const response = await fetch(new URL(healthPath, f.listener.origin({})!), { headers: { authorization: f.authorization } });
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ ok: true, value: { protocolVersion: 1, ready: false, runtime: 'unavailable' } });
            expect(f.runtimeCall).not.toHaveBeenCalled();
        } finally { await f.app.stop({}); }
    });
});

describe('CLI run lifecycle', () => {
    it('allows a completed CLI run to be polled one event at a time', async () => {
        const f = await cliFixture({ adapter: 'structural' });
        try {
            expect(await f.runtime.startRun(f.request)).toEqual({ ok: true, value: { runId, status: 'pending' } });
            await waitForLaunch(f);
            await f.emitText({ text: 'Offline reply' });
            await f.finish();
            await f.ended;
            expect(await f.runtime.events({ runId, after: 0, limit: 1 })).toMatchObject({ ok: true, value: [{ sequence: 1, kind: 'started' }] });
            expect(await f.runtime.events({ runId, after: 1, limit: 1 })).toMatchObject({ ok: true, value: [
                { sequence: 2, kind: 'agent_plugins', payload: { type: 'agent_plugins', conversationId: 'chat', state: { decision: null, excluded: [] }, plugins: [] } },
            ] });
            expect(await f.runtime.events({ runId, after: 2, limit: 1 })).toMatchObject({ ok: true, value: [
                { sequence: 3, kind: 'delta', payload: { text: 'Offline repl' } },
            ] });
            // A final "y" could begin a ya29. Google token, so it is released when the reply ends.
            expect(await f.runtime.events({ runId, after: 3, limit: 1 })).toMatchObject({ ok: true, value: [
                { sequence: 4, kind: 'delta', payload: { text: 'y' } },
            ] });
            expect(await f.runtime.events({ runId, after: 4, limit: 1 })).toMatchObject({ ok: true, value: [{ sequence: 5, kind: 'ended' }] });
            expect(await f.runtime.events({ runId, after: 5, limit: 1 })).toEqual({ ok: true, value: [] });
        } finally { await f.close(); }
    });

    it('retains partial output on a nonzero CLI exit and reports a terminal error', async () => {
        const f = await cliFixture({ adapter: 'structural' });
        try {
            expect(await f.runtime.startRun(f.request)).toMatchObject({ ok: true });
            await waitForLaunch(f);
            await f.emitText({ text: 'Partial reply' });
            await vi.waitFor(() => expect(f.publications.at(-1)?.kind).toBe('delta'));
            await f.finish({ code: 7 });
            await f.ended;
            expect(await events(f)).toMatchObject({ ok: true, value: [
                { kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'delta', payload: { text: 'Partial repl' } },
                { kind: 'delta', payload: { text: 'y' } },
                { kind: 'error', payload: { code: 'unavailable', category: 'cli_failed' } },
            ] });
            expect(f.bridgeClosed()).toBe(1);
        } finally { await f.close(); }
    });

    it('returns a conflict on a repeated Stop and retains one cancelled event', async () => {
        const f = await cliFixture({ adapter: 'structural' });
        try {
            expect(await f.runtime.startRun(f.request)).toMatchObject({ ok: true });
            await waitForLaunch(f);
            expect(await f.runtime.cancelRun(stopRequest)).toEqual({ ok: true, value: { runId, status: 'cancelled' } });
            expect(await f.runtime.cancelRun(stopRequest)).toMatchObject({ ok: false, error: { code: 'conflict' } });
            await vi.waitFor(() => expect(f.bridgeClosed()).toBe(1));
            expect(await events(f)).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'cancelled' }] });
        } finally { await f.close(); }
    });

    // Regression: finishing a pending delta publication must not append ended after the run has already been cancelled.
    it('keeps Stop terminal when the final CLI delta is still being published', async () => {
        const f = await cliFixture({ adapter: 'structural' });
        const publishing = vi.fn();
        const release = Promise.withResolvers<void>();
        const publish = f.client.publish;
        f.client.publish = async input => {
            if (input.event.kind === 'delta') { publishing(); await release.promise; }
            return publish(input);
        };
        try {
            expect(await f.runtime.startRun(f.request)).toMatchObject({ ok: true });
            await waitForLaunch(f);
            await f.emitText({ text: 'Final reply' });
            await vi.waitFor(() => expect(publishing).toHaveBeenCalledOnce());
            await f.finish();
            await vi.waitFor(() => expect(f.bridgeClosed()).toBe(1));
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(await f.runtime.cancelRun(stopRequest)).toMatchObject({ ok: true, value: { status: 'cancelled' } });
            release.resolve();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(await events(f)).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' },
                { kind: 'delta', payload: { text: 'Final repl' } }, { kind: 'delta', payload: { text: 'y' } }, { kind: 'cancelled' }] });
        } finally { release.resolve(); await f.close(); }
    });
});

describe('CLI tool routing', () => {
    it('routes a discovered CLI tool through OM with the active run identity and returns the result', async () => {
        const f = await cliFixture({ adapter: 'structural' });
        const descriptor = { ...f.client.tools[0], name: 'describe_tool' };
        f.client.loadTools = async () => ({ ok: true, value: [descriptor] });
        const execute = vi.spyOn(f.client, 'executeTool');
        const received = vi.fn();
        const runtime = runtimeWithCli({ client: f.client, async run(input) {
            received(await input.executeTool({ call: { id: 'cli-call', name: 'describe_tool', input: { name: 'campaigns' } } }));
        } });
        try {
            expect(await runtime.startRun(f.request)).toMatchObject({ ok: true });
            await f.ended;
            expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                run: expect.objectContaining({ runId, runBearer: f.request.runBearer }),
                call: expect.objectContaining({ name: 'describe_tool', input: { name: 'campaigns' } }),
            }));
            expect(received).toHaveBeenCalledWith({ content: '{"from":"OM"}' });
            expect(await events({ runtime })).toMatchObject({ ok: true, value: [
                { kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'tool_requested' }, { kind: 'tool_result' }, { kind: 'ended' },
            ] });
        } finally { await runtime.dispose({}); await f.close(); }
    });

    it('refuses a fallback CLI tool omitted from current OM discovery', async () => {
        const f = await cliFixture({ adapter: 'structural' });
        f.client.loadTools = async () => ({ ok: true, value: [] });
        const execute = vi.spyOn(f.client, 'executeTool');
        const runtime = runtimeWithCli({ client: f.client, async run(input) {
            await input.executeTool({ call: { id: 'cli-call', name: 'search_tools', input: {} } });
        } });
        try {
            expect(await runtime.startRun(f.request)).toMatchObject({ ok: true });
            await f.ended;
            expect(await events({ runtime })).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error' }] });
            expect(execute).not.toHaveBeenCalled();
        } finally { await runtime.dispose({}); await f.close(); }
    });
});

describe('CLI sandbox flags', () => {
    it('passes restrictive shell, approval and web flags to the Codex launch', async () => {
        const f = await cliFixture({ adapter: 'jini', runtimeId: 'codex' });
        try {
            expect(await f.runtime.startRun(f.request)).toMatchObject({ ok: true });
            await waitForLaunch(f);
            expect(f.launches).toHaveLength(1);
            expect(f.launches[0].argv).toEqual(expect.arrayContaining([
                'sandbox_mode="read-only"', 'features.shell_tool=false', 'approval_policy="never"', 'web_search="disabled"',
            ]));
        } finally { await f.close(); }
    });

    it('refuses a saved CLI policy that enables native shell before opening a bridge', async () => {
        const f = await cliFixture({ adapter: 'jini' });
        try {
            Object.assign(f.context.cliLaunch, { nativeCapabilities: { ...locked.nativeCapabilities, shell: true } });
            expect(await f.runtime.startRun(f.request)).toMatchObject({ ok: true });
            await f.ended;
            expect(await events(f)).toMatchObject({ ok: true, value: [{ kind: 'started' }, { kind: 'agent_plugins' }, { kind: 'error' }] });
            expect(f.prepared()).toBe(0);
            expect(f.launches).toEqual([]);
        } finally { await f.close(); }
    });
});
