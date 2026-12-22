import type { CallContext } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { createFrontendSessions } from '../src/inbound/frontend.js';
import { prepareUiSurface } from '../src/ui-tools.js';

const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
const context = { ...owner, runId: 'run' };
const surfaceId = 'weekly-spend';

async function attach({ sessions }: { sessions: ReturnType<typeof createFrontendSessions> }) {
    const response = await sessions.handle({ context: owner, request: { method: 'GET', path: '/api/frontend-sessions/stream',
        query: { capabilities: 'page.context' } } });
    const iterator = response.stream!.chunks[Symbol.asyncIterator]();
    const read = async () => JSON.parse(new TextDecoder().decode((await iterator.next()).value).slice(6));
    const { sessionId, bindToken } = await read();
    expect(sessions.bindRun({ context, runId: 'run', conversationId: 'conversation', expiresAt: 301000,
        frontendSessionId: sessionId, frontendBindToken: bindToken }).ok).toBe(true);
    await read();
    return { read, sessionId };
}

it.each(['rendered', 'failed'] as const)('records a late %s chart receipt for assistant readback', async status => {
    const timers = new Map<number, () => void>();
    const runtime = { clock: { now: () => 1000 }, ids: { next: () => crypto.randomUUID() } };
    const sessions = createFrontendSessions({ ...runtime, randomToken: () => 'binding', disconnected: async () => {},
        authorize: () => ({ ok: true, value: undefined }),
        schedule({ delayMs, callback }) { timers.set(delayMs, callback); return () => { timers.delete(delayMs); }; } });
    try {
        const { read, sessionId } = await attach({ sessions });
        const messages = prepareUiSurface({ ...runtime, surfaceId, input: { components: [{
            id: 'root', component: 'chart.spec', spec: { kind: 'bar', categoryKey: 'week',
                series: [{ key: 'spend', label: 'Spend (USD)' }], data: [{ week: '2026-12-01', spend: 98.15 }] },
        }] } });
        if (!messages.ok) throw new Error(messages.error.message);
        const result = sessions.frontend.render({ context, surfaceId, messages: messages.value });
        const { invocationId } = await read();
        const identity = { surfaceId, invocationId, runId: 'run', frontendSessionId: sessionId };
        timers.get(15000)!();
        expect(await result).toMatchObject({ ok: true, value: { status: 'sent', surfaceId } });
        const error = { code: 'invalid_input' as const, message: 'Row 1, column "spend" must contain a number.', retryable: false };
        const charts = [{ renderer: 'plugin.echarts' }];
        const receipt = status === 'rendered' ? { ...identity, status, placement: 'chat' as const, charts } : { ...identity, status, error };
        const foreign = { ...owner, scope: { ...owner.scope, ownerId: 'foreign' } };
        expect(await sessions.frontend.acknowledge({ context: foreign, result: receipt })).toMatchObject({ ok: false });
        expect(await sessions.frontend.acknowledge({ context: owner, result: receipt })).toMatchObject({ ok: true });
        const readback = await sessions.frontend.chartSurface!({ context, input: { action: 'read', surfaceId } });
        expect(readback).toMatchObject(status === 'rendered' ? { ok: true, value: { surfaceId, charts } } : { ok: false, error });
    } finally { await sessions.dispose({}); }
});
