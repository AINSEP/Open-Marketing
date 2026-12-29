import type { CallContext } from '@open-marketing/contracts';
import { expect, it, vi } from 'vitest';
import { createFrontendSessions } from '../src/inbound/frontend.js';
import { withProjectionInvalidation } from '../src/om-tools/projection-invalidation.js';
import type { StoredToolOperation } from '../src/om-tool-types.js';
import type { ToolOperationStore } from '../src/tool-operations.js';

const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'work' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'correlation', traceId: 'trace' };

async function attach({ sessions, context }: { sessions: ReturnType<typeof createFrontendSessions>; context: CallContext }) {
    const response = await sessions.handle({ context, request: { method: 'GET', path: '/api/frontend-sessions/stream',
        query: { capabilities: 'page.context' } } });
    expect(response.status).toBe(200);
    const iterator = response.stream!.chunks[Symbol.asyncIterator]();
    const read = async () => JSON.parse(new TextDecoder().decode((await iterator.next()).value).slice(6)) as Record<string, unknown>;
    const { sessionId: id, changes } = await read();
    return { id, changes, read };
}

it('sends hints only to the matching owner workspace and preserves add-on invalidation', async () => {
    const sessions = createFrontendSessions({ clock: { now: () => 1 }, ids: { next: () => crypto.randomUUID() },
        randomToken: () => 'fixture', schedule: () => () => {}, disconnected: async () => {},
        authorize: () => ({ ok: true, value: undefined }) });
    const other = { ...owner, scope: { ...owner.scope, workspaceId: 'other' } };
    try {
        const first = await attach({ sessions, context: owner });
        const second = await attach({ sessions, context: other });
        sessions.projectionChanged({ context: owner, projection: 'campaigns' });
        sessions.addonsChanged({ context: other });
        expect(await first.read()).toEqual({ type: 'projection-changed', frontendSessionId: first.id, projection: 'campaigns', changes: `${first.id}.1` });
        expect(await second.read()).toEqual({ type: 'addons-changed', frontendSessionId: second.id, changes: `${first.id}.2` });
    } finally { await sessions.dispose({}); }
});

it('tells a page that reconnects which change was the last one', async () => {
    const sessions = createFrontendSessions({ clock: { now: () => 1 }, ids: { next: () => crypto.randomUUID() },
        randomToken: () => 'fixture', schedule: () => () => {}, disconnected: async () => {},
        authorize: () => ({ ok: true, value: undefined }) });
    try {
        const before = await attach({ sessions, context: owner });
        expect((await attach({ sessions, context: owner })).changes).toBe(before.changes);
        sessions.addonsChanged({ context: owner });
        expect((await attach({ sessions, context: owner })).changes).not.toBe(before.changes);
    } finally { await sessions.dispose({}); }
});

it('reports a stale Studio attachment before the message is accepted', async () => {
    const sessions = createFrontendSessions({ clock: { now: () => 1 }, ids: { next: () => crypto.randomUUID() },
        randomToken: () => 'fixture', schedule: () => () => {}, disconnected: async () => {},
        authorize: () => ({ ok: true, value: undefined }) });
    try {
        expect(sessions.checkAttachment({ context: owner, frontendSessionId: 'stale', frontendBindToken: 'token' }))
            .toEqual({ ok: false, error: { code: 'conflict', reason: 'frontend_attachment_stale',
                message: 'Studio disconnected before your message was accepted.', retryable: true } });
    } finally { await sessions.dispose({}); }
});

it('tells an open Media page to reload after a tool saves media, including an approved generation', async () => {
    const changed = vi.fn();
    const inner = { save: async () => ({ ok: true as const, value: undefined }) } as unknown as ToolOperationStore;
    const store = withProjectionInvalidation({ store: inner, changed });
    const save = ({ name, state }: { name: string; state: Record<string, unknown> }) => store.save({ context: owner, operation: { call: { name }, state } as unknown as StoredToolOperation });
    await save({ name: 'mcp_vendor_generate_image', state: { status: 'pending', operationId: 'g' } });
    await save({ name: 'mcp_vendor_generate_image', state: { status: 'completed', operationId: 'g', output: { media: { id: 'asset-1' }, saved: 'media-library' } } });
    await save({ name: 'media_import_from_url', state: { status: 'completed', operationId: 'i', output: { media: { id: 'asset-2' } } } });
    await save({ name: 'mcp_vendor_job_status', state: { status: 'completed', operationId: 's', output: { saved: 'elsewhere' } } });
    expect(changed.mock.calls.map(([input]) => input.projection)).toEqual(['media', 'media']);
});

it('sends a language change only after a completed language save', async () => {
    const changed = vi.fn();
    const inner = { save: async () => ({ ok: true as const, value: undefined }) } as unknown as ToolOperationStore;
    const store = withProjectionInvalidation({ store: inner, changed });
    for (const status of ['pending', 'completed']) {
        await store.save({ context: owner, operation: {
            call: { name: 'om_workspace_language_set' }, state: { status },
        } as unknown as StoredToolOperation });
    }
    expect(changed.mock.calls).toEqual([[{ context: owner, projection: 'language' }]]);
});
