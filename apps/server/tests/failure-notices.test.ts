import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { evaluateFailureNotices, failureNoticePeriodMs } from '../src/alerts/failure-notices.js';
import { listAlerts } from '../src/alerts/store.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { createTraceReader } from '../src/observability/reader.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
const now = Date.parse('2026-10-03T12:00:00Z');

it('adds one in-app failure notice per period when stored failures burst above the baseline', async () => {
    const native = new Database(':memory:');
    native.exec(readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'));
    native.exec(readFileSync(new URL('../../../features/jobs/migrations/0001_jobs.sql', import.meta.url), 'utf8'));
    const observer = { observe() {} };
    const { unit } = bindServerDatabase({ native, observer, context });
    let sequence = 0;
    const app = { unit, native, context, clock: { now: () => now }, ids: { next: () => 'notice-' + ++sequence } };
    const trace = new Database(':memory:');
    const reader = createTraceReader({ open: () => trace, now: () => now });
    try {
        trace.exec('CREATE TABLE spans (started_at INTEGER, ended_at INTEGER, trace_id TEXT, failed INTEGER, outcome TEXT)');
        const insert = trace.prepare('INSERT INTO spans VALUES (?, ?, ?, ?, ?)');
        const end = Math.floor(now / failureNoticePeriodMs) * failureNoticePeriodMs;
        for (let offset = 1; offset <= 97; offset++) {
            const at = end - offset * failureNoticePeriodMs;
            insert.run(at, at + 1, 'fixture-trace', 1, 'failed');
        }
        async function read() {
            const result = await listAlerts({ ...app, query: { limit: 10 } });
            if (!result.ok) throw new Error(result.error.message);
            return result.value.items;
        }
        await evaluateFailureNotices({ ...app, countFailures: reader.failureCounts });
        expect(await read()).toEqual([]);
        for (let i = 0; i < 10; i++) insert.run(end - 100 + i, end - 99 + i, 'fixture-trace', 1, 'failed');
        await evaluateFailureNotices({ ...app, countFailures: reader.failureCounts });
        await evaluateFailureNotices({ ...app, countFailures: reader.failureCounts });
        expect((await read()).map(item => item.candidate.kind)).toEqual(['failure_burst']);
        expect(app.native.prepare('SELECT id FROM job').all()).toEqual([]);
    } finally { reader.close(); native.close(); }
});
