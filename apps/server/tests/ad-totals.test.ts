import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { metricBatchSchema, type CallContext } from '@open-marketing/contracts';
import { createSqlMetricsRepo } from '@open-marketing/measure';
import { adDays } from '../src/composition/ad-results.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { removeStateRoot } from './state-root.js';

it('returns exact ad totals when a carry exceeds the daily metric width', async () => {
    const path = mkdtempSync(join(tmpdir(), 'om-ad-totals-'));
    const native = new Database(join(path, 'metrics.sqlite'));
    try {
        native.exec(readFileSync(new URL('../../../features/measure/migrations/0003_metrics.sql', import.meta.url), 'utf8'));
        native.exec(readFileSync(new URL('../../../features/measure/migrations/0006_metrics_partition.sql', import.meta.url), 'utf8'));
        const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
            principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
        const repo = createSqlMetricsRepo({ database: bindServerDatabase({ native, context, observer: { observe() {} } }).workspace });
        const target = { pluginId: 'fixture', connectionId: 'local', accountId: 'account' };
        const days = { start: '2026-10-01', end: '2026-10-03' };
        const entity = { grain: 'ad', vendorCampaignId: 'campaign', vendorAdGroupId: 'group', vendorAdId: 'ad' };
        const batch = metricBatchSchema.parse({ schema: 'report.metrics.v1', ...target, days, grain: 'ad', currency: 'USD', timezone: 'UTC',
            mapping: { pluginId: target.pluginId, version: 'fixture', grains: { ad: { spend: { vendorField: 'cost', meaning: 'Cost in micros' } } } },
            retrievedAt: 1, dataThrough: 1, complete: true, freshness: 'fresh', finality: 'final', restated: false,
            rows: [{ day: days.start, entity, metrics: { spend: '9'.repeat(38) } }, { day: '2026-10-02', entity, metrics: { spend: '1' } }] });
        const request = { ...target, syncId: 'sync', input: { grain: batch.grain, days } };
        expect(await repo.append({ context, request, batch })).toMatchObject({ ok: true });
        const result = await adDays({ context, repo, query: { ...target, days }, offset: 0 });
        expect(result).toMatchObject({ ok: true, value: { totals: [{ metrics: { spend: '1' + '0'.repeat(38) } }] } });
    } finally {
        native.close();
        await removeStateRoot({ path });
    }
});
