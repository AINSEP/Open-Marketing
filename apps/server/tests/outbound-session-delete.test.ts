import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { expect, it } from 'vitest';
import { createOutboundTiming } from '../src/observability/outbound.js';

type Ended = { statusCode?: number; error?: unknown };

function recording() {
    const ended: Ended[] = [];
    const port: ObservabilityPort = {
        ...createNoopObservabilityPort({}),
        trackOutboundCall: () => ({ run: work => work(), end: result => { ended.push(result); } }),
    };
    const outbound = createOutboundTiming();
    outbound.bind({ port });
    const send = outbound.wrap({ fetch: async () => new Response(null, { status: 405 }) });
    return { ended, send };
}

it('does not record a server refusing to close an MCP session as a failure', async () => {
    const { ended, send } = recording();
    const response = await send('https://tools.example.test/mcp', { method: 'DELETE', headers: { 'Mcp-Session-Id': 'session-1' } });
    expect(response.status).toBe(405);
    expect(ended).toHaveLength(1);
    expect(ended[0]?.statusCode).toBeUndefined();
    expect(ended[0]?.error).toBeUndefined();
});

it('still records any other refused call with its status', async () => {
    const { ended, send } = recording();
    await send('https://tools.example.test/items/1', { method: 'DELETE' });
    await send('https://tools.example.test/mcp', { method: 'POST', headers: { 'Mcp-Session-Id': 'session-1' } });
    expect(ended.map(result => result.statusCode)).toEqual([405, 405]);
});
