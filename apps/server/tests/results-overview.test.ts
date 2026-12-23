import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import type { Lead } from '@open-marketing/leads';
import { resultsDefinitions } from '../src/om-tools/results.js';

const context: CallContext = {
    scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'results', traceId: 'results',
};
const window = { start: 1, end: 100 };

it('returns safe aggregates for the same visit and lead window', async () => {
    const [tool] = resultsDefinitions({
        webEvents: { async visitSummary(input) {
            expect(input).toEqual({ context, window });
            return { ok: true, value: { partial: true, rows: [{ channel: 'Not tagged', detail: 'fixture@example.test', visitors: 2 }] } };
        } },
        leads: { async list({ query }) {
            expect(query.createdAt).toEqual(window);
            const page = Number(query.page.cursor ?? 0) + 1;
            return { ok: true, value: {
                cursor: page === 11 ? null : String(page).padStart(2, '0'),
                items: Array.from({ length: 100 }, () => ({} as Lead)),
            } };
        } },
    });
    expect(tool.effects).toEqual(['read']);
    expect(await tool.invoke({ context, input: { window } })).toEqual({ ok: true, value: {
        window, partial: true, rows: [{ channel: 'Not tagged', visitors: 2 }], newLeads: 1100,
        notices: ['Sales, costs and returns are unavailable in this overview.', 'Visitor counts cover only the most recent 50,000 stored landings.'],
    } });
    expect(await tool.invoke({ context, input: { window: { start: 0, end: 366 * 86_400_000 + 1 } } }))
        .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
});
