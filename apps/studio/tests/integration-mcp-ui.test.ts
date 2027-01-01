/** @vitest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { useOMChatHistory } from '../src/widgets/om-chat/dock-history.hooks.js';
import { expect, it } from 'vitest';
import { buildFormSurface } from '@jini-ai/ui/mcp-ui/surfaces';
import { createChatSession, checkedFrontendFrame } from '../src/features/chat-run/index.js';
import { savedMessages } from '../src/widgets/om-chat/OMChatPane.hooks.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import { cardAnswerTransport } from '../src/widgets/om-chat/dock-transcript.hooks.js';
import { testRuntime } from './support/runtime.js';

const resource = buildFormSurface({ uri: 'ui://fixture/card', title: 'Connect fixture', fields: [{ kind: 'string', name: 'token', label: 'Token', secret: true }],
    toolName: 'integrations_request_connection', submitLabel: 'Save and enable plugin', baseParams: { __exchangeId: 'exchange' } });
const frame = { type: 'mcp-ui', runId: 'run', frontendSessionId: 'frontend', resource };
function fixture() {
    const host = testRuntime(), prompts: string[] = [];
    const finished = Promise.withResolvers<'ended' | 'cancelled' | undefined>();
    const session = createChatSession({ runtime: host.runtime, frontendSessionId: () => 'frontend',
        api: { ...createSampleStudioApi({ runtime: host.runtime }),
            async start(input) { prompts.push(input.message.text); return { ok: true, value: { runId: 'run', conversationId: 'chat', status: 'pending', expiresAt: 301000 } }; },
            async cancel({ runId }) { return { ok: true, value: { runId, status: 'cancelled' } }; },
            async *events({ signal }) {
                const abort = () => finished.resolve(undefined);
                signal.addEventListener('abort', abort, { once: true });
                const kind = await finished.promise;
                signal.removeEventListener('abort', abort);
                if (kind && !signal.aborted) yield { ok: true, value: { protocolVersion: 1, runId: 'run', eventId: 'end', sequence: 1,
                    correlationId: 'correlation', traceId: 'trace', kind, payload: {} } } as const;
            },
        }, async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
    return { prompts, session, finish: ({ kind }: { kind: 'ended' | 'cancelled' }) => finished.resolve(kind) };
}
it('accepts bounded MCP-UI only for the current frontend and run', () => {
    const run = { runId: 'run', frontendSessionId: 'frontend' };
    expect(checkedFrontendFrame({ input: frame, sessionId: 'frontend', run })).toEqual({ ok: true, type: 'surface' });
    for (const input of [{ ...frame, runId: 'other' }, { ...frame, frontendSessionId: 'other' },
        { ...frame, resource: { ...resource, resource: { ...resource.resource, text: 'x'.repeat(65537) } } }])
        expect(checkedFrontendFrame({ input, sessionId: 'frontend', run })).toMatchObject({ ok: false });
});
it.each(['Stop', 'a server cancellation event', 'New conversation'] as const)('keeps the newest document per URI in ephemeral slots and clears it on %s', async action => {
    const f = fixture();
    const done = Promise.withResolvers<void>();
    try {
        await f.session.transport.startRun({ signal: new AbortController().signal, history: [{ id: 'user', role: 'user', content: 'Connect fixture' }] },
            { onEvent() {}, onDone: () => done.resolve(), onError() {} });
        f.session.receiveSurface({ input: frame });
        const updated = { ...frame, resource: { ...resource, resource: { ...resource.resource, text: '<p>Saved, unverified.</p>' } } };
        f.session.receiveSurface({ input: updated });
        f.session.receiveSurface({ input: { ...frame, runId: 'foreign' } });
        expect(f.session.getSnapshot().mcpSurfaces).toEqual([updated]);
        expect(f.session.getSnapshot().messages).toHaveLength(1);
        expect(savedMessages({ state: f.session.getSnapshot() }).at(-1)?.events).toContainEqual({ kind: 'ext', name: 'mcp-ui', data: updated.resource });
        if (action === 'Stop') {
            await f.session.cancel();
            expect(f.session.getSnapshot().status).toBe('cancelled');
        } else if (action === 'a server cancellation event') {
            f.finish({ kind: 'cancelled' }); await done.promise;
            expect(f.session.getSnapshot().status).toBe('cancelled');
        } else {
            f.finish({ kind: 'ended' }); await done.promise;
            expect(f.session.getSnapshot()).toMatchObject({ status: 'complete', mcpSurfaces: [updated] });
            await f.session.newConversation();
            expect(f.session.getSnapshot()).toMatchObject({ status: 'idle', conversationId: null, messages: [] });
        }
        expect(f.session.getSnapshot().mcpSurfaces).toEqual([]);
    } finally { f.session.dispose(); }
});
it('refuses a pasted token when secure ingress is unavailable, before transcript or run dispatch', async () => {
    const f = fixture(); const token = 'sk-proj-' + 'aB9xY7'.repeat(12);
    try {
        await expect(f.session.transport.startRun({ signal: new AbortController().signal, history: [{ id: 'user', role: 'user', content: 'Please save my API key: ' + token }] }, { onEvent() {}, onDone() {}, onError() {} })).rejects.toThrow('Token save failed.');
        expect(f.prompts).toHaveLength(0);
        expect(f.session.getSnapshot().secureNotice).toContain('Token save failed.');
        expect(JSON.stringify([f.prompts, f.session.getSnapshot().messages])).not.toContain(token);
    } finally { f.session.dispose(); }
});

function waitingChats() {
    const host = testRuntime();
    const starts: (string | undefined)[] = [], stops: string[] = [];
    const session = createChatSession({ runtime: host.runtime, frontendSessionId: () => 'frontend',
        api: { ...createSampleStudioApi({ runtime: host.runtime }),
            async conversation({ conversationId }) {
                return { ok: true, value: { conversation: { conversationId, title: 'History', createdAt: 1, updatedAt: 1 },
                    messages: [{ id: 'past', role: 'user', text: 'Earlier' }], cursor: null } };
            },
            async start({ conversationId }) {
                starts.push(conversationId);
                return { ok: true, value: { runId: starts.length === 1 ? 'run' : 'other', conversationId: conversationId ?? 'chat', status: 'pending', expiresAt: 301000 } };
            },
            async cancel({ runId }) { stops.push(runId); return { ok: true, value: { runId, status: 'cancelled' } }; },
            async *events({ signal }) {
                await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
                yield* [];
            },
        }, async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
    const start = () => session.transport.startRun({ signal: new AbortController().signal, history: [{ id: 'user', role: 'user', content: 'Connect fixture' }] },
        { onEvent() {}, onDone() {}, onError() {} });
    return { host, session, start, starts, stops };
}

it('keeps a waiting exchange in its own chat across New chat, history, send and Stop', async () => {
    const { session, start, starts, stops } = waitingChats();
    try {
        await start();
        session.receiveSurface({ input: frame });
        const sent: unknown[] = [];
        const answer = () => cardAnswerTransport({ session, post: async (_url, init) => {
            sent.push(init?.body);
            return new Response(null, { status: 202 });
        } });
        const stale = answer();
        const body = JSON.stringify({ params: { __exchangeId: 'exchange' } });
        const dock = renderHook(() => useOMChatHistory({ session, state: session.getSnapshot(), open: true, busy: true, loading: false }));
        expect(dock.result.current.navigationDisabled).toBe(false);
        await dock.result.current.create();
        dock.unmount();
        expect(session.getSnapshot()).toMatchObject({ conversationId: null, messages: [], mcpSurfaces: [] });
        await session.cancel();
        await session.selectConversation({ conversationId: 'older' });
        expect(session.getSnapshot().messages[0]?.text).toBe('Earlier');
        await start();
        session.receiveSurface({ input: frame });
        expect(session.getSnapshot().mcpSurfaces).toEqual([]);
        await expect(stale('fixture', { body })).rejects.toThrow();
        expect(sent).toEqual([]);
        await session.transport.stopRun('run');
        expect(stops).toEqual([]);
        await session.cancel();
        expect(stops).toEqual(['other']);
        await session.selectConversation({ conversationId: 'chat' });
        expect(session.currentRun()?.runId).toBe('run');
        expect(session.getSnapshot().mcpSurfaces).toEqual([frame]);
        expect(savedMessages({ state: session.getSnapshot() }).at(-1)).toMatchObject({ runId: 'run', runStatus: 'running',
            events: [{ kind: 'ext', name: 'mcp-ui', data: resource }] });
        await answer()('fixture', { body });
        expect(sent).toEqual([body]);
        await session.send({ text: 'Still held' });
        expect(starts).toEqual([undefined, 'older']);
        await session.cancel();
        expect(stops).toEqual(['other', 'run']);
    } finally { session.dispose(); }
});

it('opens history directly from a waiting card and rejects a send crossing the switch', async () => {
    const { session, start, starts } = waitingChats();
    try {
        await start();
        session.receiveSurface({ input: frame });
        await session.selectConversation({ conversationId: 'older' });
        expect(session.getSnapshot().conversationId).toBe('older');
        const pending = session.send({ text: 'For older only' });
        await session.newConversation();
        await pending;
        expect(starts).toEqual([undefined]);
        await session.selectConversation({ conversationId: 'chat' });
        expect(session.getSnapshot().mcpSurfaces).toEqual([frame]);
    } finally { session.dispose(); }
});

it('pauses the progress warning while a card waits and restarts it after delivery', async () => {
    const { host, session, start } = waitingChats();
    try {
        await start();
        host.advance({ ms: 60000 });
        expect(session.getSnapshot().waitingForProgress).toBe(true);
        session.receiveSurface({ input: frame });
        expect.soft(session.getSnapshot().waitingForProgress).toBeFalsy();
        host.advance({ ms: 61000 });
        expect.soft(session.getSnapshot().waitingForProgress).toBeFalsy();
        const post = cardAnswerTransport({ session, post: async () => new Response(null, { status: 202 }) });
        await post('fixture');
        host.advance({ ms: 59999 });
        expect.soft(session.getSnapshot().waitingForProgress).toBeFalsy();
        host.advance({ ms: 1 });
        expect(session.getSnapshot().waitingForProgress).toBe(true);
    } finally { session.dispose(); }
});
