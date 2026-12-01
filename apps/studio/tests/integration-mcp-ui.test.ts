/** @vitest-environment jsdom */
import { expect, it } from 'vitest';
import { buildFormSurface } from '@jini-ai/ui/mcp-ui/surfaces';
import { createChatSession, checkedFrontendFrame } from '../src/features/chat-run/index.js';
import { savedMessages } from '../src/widgets/om-chat/OMChatPane.hooks.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

const resource = buildFormSurface({ uri: 'ui://fixture/card', title: 'Connect fixture', fields: [{ kind: 'string', name: 'token', label: 'Token', secret: true }],
    toolName: 'integrations_request_connection', submitLabel: 'Save and enable plugin', baseParams: { __exchangeId: 'exchange' } });
const frame = { type: 'mcp-ui', runId: 'run', frontendSessionId: 'frontend', resource };
function fixture() {
    const host = testRuntime(), prompts: string[] = [];
    const session = createChatSession({ runtime: host.runtime, frontendSessionId: () => 'frontend',
        api: { ...createSampleStudioApi({ runtime: host.runtime }),
            async start(input) { prompts.push(input.message.text); return { ok: true, value: { runId: 'run', status: 'pending', expiresAt: 301000 } }; },
            async *events({ signal }) { await new Promise<void>(resolve => { signal.addEventListener('abort', () => resolve(), { once: true }); }); },
        }, async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
    return { host, prompts, session };
}
it('accepts bounded MCP-UI only for the current frontend and run', () => {
    const run = { runId: 'run', frontendSessionId: 'frontend' };
    expect(checkedFrontendFrame({ input: frame, sessionId: 'frontend', run })).toEqual({ ok: true, type: 'surface' });
    for (const input of [{ ...frame, runId: 'other' }, { ...frame, frontendSessionId: 'other' },
        { ...frame, resource: { ...resource, resource: { ...resource.resource, text: 'x'.repeat(65537) } } }])
        expect(checkedFrontendFrame({ input, sessionId: 'frontend', run })).toMatchObject({ ok: false });
});
it('keeps the newest document per URI in ephemeral slots and clears it on a new conversation', async () => {
    const f = fixture();
    try {
        await f.session.transport.startRun({ signal: new AbortController().signal, history: [{ id: 'user', role: 'user', content: 'Connect fixture' }] }, { onEvent() {}, onDone() {}, onError() {} });
        f.session.receiveSurface({ input: frame });
        const updated = { ...frame, resource: { ...resource, resource: { ...resource.resource, text: '<p>Saved, unverified.</p>' } } };
        f.session.receiveSurface({ input: updated });
        f.session.receiveSurface({ input: { ...frame, runId: 'foreign' } });
        expect(f.session.getSnapshot().mcpSurfaces).toEqual([updated]);
        expect(f.session.getSnapshot().messages).toHaveLength(1);
        expect(savedMessages({ state: f.session.getSnapshot() }).at(-1)?.events).toContainEqual({ kind: 'ext', name: 'mcp-ui', data: updated.resource });
        await f.session.cancel();
        expect(f.session.getSnapshot().mcpSurfaces).toEqual([]);
        await f.session.newConversation();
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
