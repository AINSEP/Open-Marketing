/** A refused result fetch is told, waits longer each time, and clears after a new sign-in. */
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createNoopTracker } from '@jini-ai/diagnostics/observability';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import { createSqlCredentialAudit } from '@open-marketing/credentials';
import { createMemoryWorkspaceRepo } from '@open-marketing/workspaces';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindReporting } from '../src/composition/reporting.js';
import { syncWaiting } from '../src/composition/sync-health.js';
import { createFormWorkers } from '../src/composition/workers.js';
import { maskedErrors } from '../src/observability/error-text.js';
import { createTiming } from '../src/observability/timing.js';
import { savedResultsDefinition } from '../src/om-tools.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: '00000000-0000-4000-8000-000000000001' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'sync-correlation', traceId: 'sync-trace', runId: 'sync-run' };
const key = { pluginId: 'fixture-ads', connectionId: 'fixture-connection', accountId: 'fixture-account' };
const start = Date.parse('2026-10-03T12:00:00Z');
const quarterHour = 15 * 60_000;
type Host = NonNullable<Parameters<typeof bindReporting>[0]['host']>;

function value<T>({ result }: { result: Outcome<T> }): T {
    if (!result.ok) throw new Error(result.error.code);
    return result.value;
}

function fixture({ jobSpan }: { jobSpan?: ReturnType<typeof createTiming>['job'] }) {
    const native = new Database(':memory:');
    for (const migration of ['../../../features/jobs/migrations/0001_jobs.sql', '../../../features/measure/migrations/0003_metrics.sql',
        '../../../features/measure/migrations/0006_metrics_partition.sql', '../migrations/0006_alerts.sql',
        '../../../features/credentials/migrations/0001_credentials.sql'])
        native.exec(readFileSync(new URL(migration, import.meta.url), 'utf8'));
    native.prepare(`INSERT INTO om_credential_connection (owner_id, workspace_id, connection_id, plugin_id, status, version, ciphertext, aad_digest)
        VALUES (?, ?, ?, ?, 'connected', 1, 'sealed', 'digest')`).run(context.scope.ownerId, context.scope.workspaceId, key.connectionId, key.pluginId);
    let instant = start, sequence = 0;
    const clock = { now: () => instant };
    const ids = { next: () => 'sync-fixture-' + String(++sequence).padStart(4, '0') };
    const observer = { observe() {} };
    const host: Host = { async invokeCapability() { throw new Error('Unconfigured fixture capability'); },
        async preflightCapability() { return { ok: true, value: undefined }; } };
    const invokeCapability = vi.spyOn(host, 'invokeCapability');
    const database = bindServerDatabase({ native, observer, context });
    const { scope } = context;
    // The real repository, so its owner check applies here as it does in the app.
    const bindings = createMemoryWorkspaceRepo({ workspaces: [scope], connections: [{ scope, connectionId: key.connectionId }],
        bindings: [{ id: 'binding', scope, connectionId: key.connectionId, externalAccountId: key.accountId }] });
    const reporting = bindReporting({ database: database.workspace, unit: database.unit, clock, ids, observer, host,
        schedule: () => () => {} }, { connections: database.workspace, accounts: { bindings } });
    const worker = createFormWorkers({ context, clock, ids, observer, unit: database.unit, reporting, jobSpan,
        forms: { async accept() { throw new Error('Unexpected forms job'); } },
        schedule() { throw new Error('Unexpected worker scheduling'); } });
    /** One scheduled fetch answered with the given platform failure. */
    async function fetchFails(required: { code: 'forbidden' | 'unavailable'; syncId: string }) {
        invokeCapability.mockImplementationOnce(async input => {
            Object.assign(input.egress!, { reachedWire: true });
            return { ok: false, error: { code: required.code, message: 'Fixture refusal', retryable: false } };
        });
        value({ result: await reporting.enqueue({ context, request: { ...key, syncId: required.syncId,
            input: { grain: 'campaign', days: { start: '2026-10-01', end: '2026-10-02' } } } }) });
        await worker.processOne();
    }
    return {
        native, database, clock, ids, reporting, fetchFails,
        waiting: () => syncWaiting({ ...key, context, db: database.workspace, unit: database.unit, now: instant }),
        problems: async () => value({ result: await reporting.syncProblems!({ context }) }),
        advance({ ms }: { ms: number }) { instant += ms; },
        async close() { await worker.stop({}); native.close(); },
    };
}

it('reports a refused account at once, spaces the next tries and clears on a new sign-in', async () => {
    const f = fixture({});
    try {
        await f.fetchFails({ code: 'forbidden', syncId: 'first' });
        const refused = { ...key, reason: 'access_refused', since: start, lastSuccessAt: null, retrying: true };
        expect(await f.problems()).toEqual([refused]);
        expect(await f.waiting()).toBe(true);
        f.advance({ ms: quarterHour });
        expect(await f.waiting()).toBe(false);
        await f.fetchFails({ code: 'forbidden', syncId: 'second' });
        f.advance({ ms: quarterHour - 1 });
        expect(await f.waiting()).toBe(true);
        expect(await f.problems()).toEqual([refused]);

        const results = savedResultsDefinition({ reporting: f.reporting });
        expect(await results.invoke({ context, input: {}, signal: new AbortController().signal }))
            .toEqual({ ok: true, value: { problems: [refused] } });
        const assistant: CallContext = { ...context, principal: { kind: 'agent', runId: 'sync-run', agentInstanceId: 'sync-agent' } };
        expect(await results.invoke({ context: assistant, input: {}, signal: new AbortController().signal }))
            .toEqual({ ok: true, value: { problems: [refused] } });

        const audit = createSqlCredentialAudit({ db: f.database.workspace, clock: f.clock, ids: f.ids });
        value({ result: await audit.record({ context, connectionId: key.connectionId, operation: 'credentials.connect' }) });
        expect(await f.problems()).toEqual([]);
        expect(await f.waiting()).toBe(false);
    } finally { await f.close(); }
});

it('stays quiet about a short failure and names a connection waiting for a new sign-in', async () => {
    const f = fixture({});
    try {
        await f.fetchFails({ code: 'unavailable', syncId: 'timeout' });
        expect(await f.problems()).toEqual([]);
        expect(await f.waiting()).toBe(false);
        f.native.prepare("UPDATE om_credential_connection SET status='reconnect_required'").run();
        expect(await f.problems()).toEqual([expect.objectContaining({ reason: 'sign_in_expired', retrying: false })]);
    } finally { await f.close(); }
});

it('saves the code and reason of a refused fetch with the failed job', async () => {
    const reportError = vi.fn();
    const port = maskedErrors({ port: { ...createNoopObservabilityPort({}), reportError } });
    const f = fixture({ jobSpan: createTiming({ tracker: createNoopTracker({}), port }).job });
    try {
        await f.fetchFails({ code: 'forbidden', syncId: 'first' });
        expect(reportError.mock.calls.map(([report]) => ({ message: report.error.message, ...report.context })))
            .toEqual([{ message: 'Fixture refusal', operation: 'job.run', level: 'error', label: 'measure.sync_metrics',
                attributes: { 'om.error': 'JobError', 'om.code': 'forbidden' } }]);
    } finally { await f.close(); }
});
