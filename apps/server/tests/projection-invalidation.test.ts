import type { CallContext } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { createFrontendSessions } from '../src/inbound/frontend.js';

const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'work' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'correlation', traceId: 'trace' };

async function attach({ sessions, context }: { sessions: ReturnType<typeof createFrontendSessions>; context: CallContext }) {
    const response = await sessions.handle({ context, request: { method: 'GET', path: '/api/frontend-sessions/stream',
        query: { capabilities: 'page.context' } } });
    expect(response.status).toBe(200);
    const iterator = response.stream!.chunks[Symbol.asyncIterator]();
    const read = async () => JSON.parse(new TextDecoder().decode((await iterator.next()).value).slice(6)) as Record<string, unknown>;
    return { id: (await read()).sessionId, read };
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
        expect(await first.read()).toEqual({ type: 'projection-changed', frontendSessionId: first.id, projection: 'campaigns' });
        expect(await second.read()).toEqual({ type: 'addons-changed', frontendSessionId: second.id });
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
