import { createHash } from 'node:crypto';
/** Written-only regressions: real SQLite/outbox, fixture capability and injected scheduling. */
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { metricBatchSchema } from '@open-marketing/contracts';
import type { CallContext, ObserverEvent, Outcome, PluginCapabilitiesFactory } from '@open-marketing/contracts';
import { createSqlJobRepo } from '@open-marketing/jobs';
import { metricSyncRequestSchema } from '@open-marketing/measure';
import type { LeadsService } from '@open-marketing/leads';
import { createMemoryCampaignRepo } from '@open-marketing/campaigns';
import { createMemoryCatalog } from '@jini-ai/core/tool-catalog-memory';
import { toOmCommand } from '../src/composition/om-command-surface.js';
import type { ToolMetadata } from '@jini-ai/core';
import { createMemoryAccountDispatchLock, createMemoryConfirmationExchange, createMemorySafetyRepo } from '@open-marketing/safety';
import { buildOmToolDefinitions, createOmTools, listOmTools } from '../src/om-tools.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { formRetryPolicy } from '../src/composition/forms.js';
import { bindReporting, localDayStart, reportingJob } from '../src/composition/reporting.js';
import { createFormWorkers } from '../src/composition/workers.js';
import { bindAgentPluginBackends, bindAgentPluginJobs } from '../src/composition/agent-plugin-backends.js';
import { createEgressLane } from '../src/composition/egress-lane.js';
import { createSubjectLane } from '../src/composition/subject-lane.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'reporting-correlation', traceId: 'reporting-trace', runId: 'reporting-run' };
const now = Date.parse('2026-10-03T12:00:00Z');
const batch = metricBatchSchema.parse({
    schema: 'report.metrics.v1', pluginId: 'fixture-ads', connectionId: 'fixture-connection', accountId: 'fixture-account',
    currency: 'USD', timezone: 'UTC', grain: 'campaign', days: { start: '2026-10-01', end: '2026-10-02' },
    retrievedAt: now, dataThrough: now - 1000, complete: true, freshness: 'fresh', finality: 'provisional', restated: false,
    mapping: { pluginId: 'fixture-ads', version: 'fixture-v1', grains: { campaign: {
        spend: { vendorField: 'cost', meaning: 'Account currency micros' },
        impressions: { vendorField: 'impressions', meaning: 'Served impressions' },
        clicks: { vendorField: 'clicks', meaning: 'All clicks' },
    } } },
    rows: [{ day: '2026-10-01', entity: { grain: 'campaign', vendorCampaignId: 'campaign-1' },
        metrics: { spend: '9007199254740993', impressions: '10', clicks: null } }],
});
const request = metricSyncRequestSchema.parse({ syncId: 'sync-1', pluginId: batch.pluginId, connectionId: batch.connectionId,
    accountId: batch.accountId, input: { grain: batch.grain, days: batch.days } });
const query = { pluginId: request.pluginId, connectionId: request.connectionId, accountId: request.accountId, ...request.input };
type Host = NonNullable<Parameters<typeof bindReporting>[0]['host']>;

/** Failed setup must fail the test rather than skip its assertions. */
function value<T>({ result }: { result: Outcome<T> }): T {
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.code);
    return result.value;
}

/** Only the owning migrations are applied to a temporary fixture, never a product database.
 * Reopening the file proves enqueued work and observations survive binding/native-handle restart. */
function fixture(_input: Record<string, never>) {
    const directory = mkdtempSync(join(tmpdir(), 'om-p1-reporting-'));
    const path = join(directory, 'fixture.sqlite');
    let native = new Database(path);
    native.pragma('foreign_keys = ON');
    native.exec(readFileSync(new URL('../../../features/jobs/migrations/0001_jobs.sql', import.meta.url), 'utf8'));
    native.exec(readFileSync(new URL('../../../features/measure/migrations/0003_metrics.sql', import.meta.url), 'utf8'));
    native.exec(readFileSync(new URL('../../../features/measure/migrations/0006_metrics_partition.sql', import.meta.url), 'utf8'));
    native.exec(readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'));
    let instant = now, sequence = 0;
    const clock = { now: () => instant };
    const ids = { next: () => 'reporting-fixture-' + String(++sequence).padStart(4, '0') };
    const events: ObserverEvent[] = [];
    const observer = { observe(event: ObserverEvent) { events.push(event); } };
    // Keep the generic host method's contract; Vitest's spy exposes its mock controls separately.
    const host: Host = { async invokeCapability() { throw new Error('Unconfigured fixture capability'); },
        async preflightCapability() { return { ok: true, value: undefined }; } };
    const invokeCapability = vi.spyOn(host, 'invokeCapability').mockResolvedValue({ ok: true, value: batch });
    const timers: { delayMs: number; callback: () => void; cancel: ReturnType<typeof vi.fn> }[] = [];
    let database = bindServerDatabase({ native, observer, context });
    return {
        context, clock, ids, observer, events, host, invokeCapability, timers,
        get native() { return native; },
        get unit() { return database.unit; },
        binding(options?: Parameters<typeof bindReporting>[1]) { return bindReporting({ database: database.workspace, unit: database.unit, clock, ids, observer, host,
            schedule(input) { const timer = { ...input, cancel: vi.fn() }; timers.push(timer); return timer.cancel; } }, options); },
        advance({ ms }: { ms: number }) { instant += ms; },
        restart() { native.close(); native = new Database(path); native.pragma('foreign_keys = ON'); database = bindServerDatabase({ native, observer, context }); },
        close() { native.close(); rmSync(directory, { force: true, recursive: true }); },
    };
}

/** Drive the production registry explicitly; no polling loop or forms handler may run. */
function workers(required: { fixture: ReturnType<typeof fixture>; reporting: ReturnType<typeof bindReporting> }) {
    return createFormWorkers({ ...required.fixture, reporting: required.reporting,
        forms: { async accept() { throw new Error('Unexpected forms job'); } },
        schedule() { throw new Error('Unexpected worker scheduling'); } });
}

it('stores fixture capability observations through the durable reporting worker after restart', async () => {
    const f = fixture({});
    try {
        const receipt = value({ result: await f.binding().enqueue({ context, request }) });
        expect(f.host.invokeCapability).not.toHaveBeenCalled();
        f.restart();
        const reporting = f.binding(), worker = workers({ fixture: f, reporting });
        expect(await worker.processOne()).toEqual({ kind: 'completed', state: 'succeeded', jobId: receipt.jobId });
        expect(f.host.invokeCapability).toHaveBeenCalledOnce();
        expect(f.host.invokeCapability).toHaveBeenCalledWith({ context, pluginId: request.pluginId, capabilityId: 'report.metrics.v1',
            connection: { connectionId: request.connectionId, accountId: request.accountId }, input: request.input,
            egress: { reachedWire: false, refused: false } },
        expect.objectContaining({ signal: expect.any(AbortSignal) }));
        const days = value({ result: await reporting.repo.readDays({ context, query }) });
        expect(days).toHaveLength(1);
        expect(days[0]!.batch.rows[0]!.metrics).toEqual({ spend: '9007199254740993', impressions: '10', clicks: null });
        expect(f.timers[0]!.cancel).toHaveBeenCalledOnce();
        // Successful campaign sync seeds a due weekly report; no evidence in its prior week stops recurrence.
        expect(await worker.processOne()).toMatchObject({ kind: 'completed', state: 'succeeded' });
        expect(await worker.processOne()).toEqual({ kind: 'idle' });
        await worker.stop({});
        f.restart();
        expect(value({ result: await f.binding().repo.readDays({ context, query }) })).toEqual(days);
    } finally { f.close(); }
});

it.each([
    { retryAfter: '10', feedback: 30000 },
    { retryAfter: new Date(now + 30000).toUTCString(), feedback: 10000 },
])('retries one quota response at the later deadline and refunds only empty lane deferrals ($retryAfter)', async ({ retryAfter, feedback }) => {
    const f = fixture({});
    const due = now + 30000;
    const calls: string[] = [];
    let partial = false;
    const createCapabilities: PluginCapabilitiesFactory = deps => ({ 'report.metrics.v1': async ({ input, connection }) => {
        const url = 'https://fixture.invalid/' + connection.accountId;
        const reply = await deps.fetch(url);
        if (reply.status === 429) {
            deps.pace!.defer({ untilMs: deps.clock.now({}) + feedback });
            return { ok: false, error: { code: 'limit_exceeded', message: 'Fixture quota', retryable: true } };
        }
        if (partial) {
            deps.pace!.defer({ untilMs: deps.clock.now({}) + 5000 });
            await deps.fetch(url);
        }
        return { ok: true, value: metricBatchSchema.parse({ ...batch, ...input, ...connection, rows: [],
            mapping: { ...batch.mapping, grains: { account: batch.mapping.grains.campaign } } }) };
    } });
    const host = bindAgentPluginBackends({ ...f, projectRoot: '/fixture', mode: 'read_only',
        egressLane: createEgressLane({ clock: f.clock, wait: async () => ({ ok: true, value: undefined }) }),
        accountLocks: createMemoryAccountDispatchLock(f),
        subjectLane: createSubjectLane({ async resolveSubject() { return { ok: true, value: null }; } }),
        jobs: bindAgentPluginJobs({ ...f, unit: f.unit }), safetyRepo: createMemorySafetyRepo({ ...f, ownerTimezone: 'UTC' }),
        addons: { async list() { throw new Error('Unexpected catalog scan'); } },
        integrations: { async access() { throw new Error('Unexpected credential access'); } },
        accounts: { async find({ externalAccountId }) { return { ok: true, value: { id: externalAccountId, externalAccountId, scope: context.scope, connectionId: request.connectionId } }; } },
        async state() { return { enabled: true, admitted: true, bundled: false, metadata: {},
            entryUrl: 'file:///fixture/index.mjs', revision: 'a'.repeat(64),
            capabilities: [{ capabilityId: 'report.metrics.v1', pluginId: request.pluginId, version: 1,
                effects: ['read'], admitted: true, schemaFingerprint: 'b'.repeat(64) }] }; },
        async loadModule() { return { createCapabilities }; },
        async moduleDigest() { return 'c'.repeat(64); },
        async wait(_input, options) {
            return new Promise(resolve => options?.signal?.addEventListener('abort', () => resolve({ ok: false,
                error: { code: 'cancelled', retryable: false, message: 'Fixture timer cleared' } }), { once: true }));
        },
        async fetch(url) {
            calls.push(new URL(String(url)).pathname.slice(1));
            return calls.length === 1 ? new Response(null, { status: 429, headers: { 'Retry-After': retryAfter } }) : Response.json({});
        },
    });
    f.invokeCapability.mockImplementation(host.invokeCapability);
    try {
        const reporting = f.binding();
        const refresh = { ...request, input: { ...request.input, grain: 'account' as const } };
        const first = value({ result: await reporting.enqueue({ context, request: refresh }) });
        const blocked = value({ result: await reporting.enqueue({ context, request: { ...refresh, syncId: 'fresh' } }) });
        const independent = value({ result: await reporting.enqueue({ context, request: { ...refresh, syncId: 'independent', accountId: 'other' } }) });
        const initial = workers({ fixture: f, reporting });
        const state = ({ jobId }: { jobId: string }) => f.native.prepare('SELECT state, attempts, available_at, lease_token FROM job WHERE id=?').get(jobId);
        expect(await initial.processOne()).toMatchObject({ state: 'retry', jobId: first.jobId });
        expect(state({ jobId: first.jobId })).toEqual({ state: 'retry', attempts: 1, available_at: due, lease_token: null });
        expect(await initial.processOne()).toMatchObject({ state: 'retry', jobId: blocked.jobId });
        expect(state({ jobId: blocked.jobId })).toEqual({ state: 'retry', attempts: 0, available_at: due, lease_token: null });
        expect(await initial.processOne()).toMatchObject({ state: 'succeeded', jobId: independent.jobId });
        expect(calls).toEqual([request.accountId, 'other']);
        await initial.stop({});
        f.restart();
        const reopened = f.binding(), worker = workers({ fixture: f, reporting: reopened });
        expect(f.native.prepare("SELECT event_type, state, attempt FROM job_attempt WHERE job_id=? AND event_type IN ('dispatch','defer')").all(blocked.jobId))
            .toEqual([{ event_type: 'defer', state: 'retry', attempt: 0 }]);
        f.advance({ ms: 29999 });
        expect(await worker.processOne()).toEqual({ kind: 'idle' });
        expect(calls).toEqual([request.accountId, 'other']);
        f.advance({ ms: 1 });
        expect(await worker.processOne()).toMatchObject({ state: 'succeeded', jobId: first.jobId });
        expect(await worker.processOne()).toMatchObject({ state: 'succeeded', jobId: blocked.jobId });
        expect(state({ jobId: first.jobId })).toMatchObject({ attempts: 2 });
        expect(state({ jobId: blocked.jobId })).toMatchObject({ attempts: 1 });
        partial = true;
        const paged = value({ result: await reopened.enqueue({ context, request: { ...refresh, syncId: 'partial' } }) });
        expect(await worker.processOne()).toMatchObject({ state: 'retry', jobId: paged.jobId });
        expect(state({ jobId: paged.jobId })).toMatchObject({ attempts: 1, available_at: due + 5000 });
        expect(calls).toEqual([request.accountId, 'other', request.accountId, request.accountId, request.accountId]);
        expect(await worker.processOne()).toEqual({ kind: 'idle' });
        await worker.stop({});
    } finally { f.close(); }
});

it('defers a fresh same-account refresh at zero attempts after restarting the reporting worker', async () => {
    const f = fixture({});
    const until = now + 30000;
    const throttled = { ok: false, error: { code: 'limit_exceeded', message: 'Fixture quota', retryable: true } } as const;
    f.invokeCapability.mockImplementationOnce(async input => {
        Object.assign(input.egress!, { reachedWire: true, cooldownUntil: until });
        return throttled;
    });
    try {
        const reporting = f.binding();
        const original = value({ result: await reporting.enqueue({ context, request }) });
        const initial = workers({ fixture: f, reporting });
        expect(await initial.processOne()).toMatchObject({ jobId: original.jobId, state: 'retry' });
        await initial.stop({});
        f.restart();

        const reopened = f.binding();
        const worker = workers({ fixture: f, reporting: reopened });
        const fresh = value({ result: await reopened.enqueue({ context, request: { ...request, syncId: 'fresh-after-restart',
            input: { ...request.input, days: { start: '2026-10-02', end: '2026-10-03' } } } }) });
        expect(await worker.processOne()).toMatchObject({ jobId: fresh.jobId, state: 'retry' });
        expect(f.native.prepare('SELECT attempts, available_at FROM job WHERE id=?').get(fresh.jobId)).toEqual({ attempts: 0, available_at: until });
        expect(f.invokeCapability).toHaveBeenCalledTimes(1);

        const other = value({ result: await reopened.enqueue({ context, request: { ...request, syncId: 'other-account', accountId: 'other' } }) });
        f.invokeCapability.mockResolvedValueOnce({ ok: false, error: { code: 'forbidden', message: 'Fixture account', retryable: false } });
        expect(await worker.processOne()).toMatchObject({ jobId: other.jobId, state: 'failed' });
        expect(f.invokeCapability).toHaveBeenCalledTimes(2);
        f.advance({ ms: 30000 });
        expect(await worker.processOne()).toMatchObject({ jobId: original.jobId, state: 'succeeded' });
        expect(f.invokeCapability).toHaveBeenCalledTimes(3);
    } finally { f.close(); }
});

it('deduplicates refresh requests and sync replay while rejecting changed arguments', async () => {
    const f = fixture({});
    try {
        const reporting = f.binding();
        const first = value({ result: await reporting.enqueue({ context, request }) });
        expect(await reporting.enqueue({ context: { ...context, traceId: 'new-trace' }, request })).toEqual({ ok: true,
            value: { ...first, status: 'existing' } });
        expect(await reporting.enqueue({ context, request: { ...request, connectionId: 'other' } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        const worker = workers({ fixture: f, reporting });
        expect(await worker.processOne()).toMatchObject({ kind: 'completed', state: 'succeeded' });
        expect(await reporting.sync({ context, request })).toEqual({ ok: true, value: { syncId: request.syncId, status: 'existing' } });
        expect(f.native.prepare('SELECT COUNT(*) AS count FROM job').get()).toEqual({ count: 2 });
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='alerts.weekly_report'").get()).toEqual({ count: 1 });
        expect(f.native.prepare('SELECT COUNT(*) AS count FROM measure_metrics_partition').get()).toEqual({ count: 1 });
        expect(f.native.prepare('SELECT COUNT(*) AS count FROM measure_metrics_reach').get()).toEqual({ count: 1 });
        await worker.stop({});
    } finally { f.close(); }
});

it.each(['forbidden', 'limit_exceeded'] as const)('preserves %s without inventing zero metrics and retries throttling', async code => {
    const f = fixture({});
    try {
        const error = { code, retryable: false, message: 'Fixture capability refusal' };
        f.invokeCapability.mockResolvedValue({ ok: false, error });
        const reporting = f.binding();
        expect(await reporting.sync({ context, request })).toEqual({ ok: false, error });
        const receipt = value({ result: await reporting.enqueue({ context, request }) });
        const worker = workers({ fixture: f, reporting });
        expect(await worker.processOne()).toEqual({ kind: 'completed', state: code === 'limit_exceeded' ? 'retry' : 'failed', jobId: receipt.jobId });
        expect(f.events).toContainEqual({ operation: 'server.forms.worker', outcome: code,
            correlationId: context.correlationId, traceId: context.traceId, runId: context.runId });
        expect(await reporting.repo.readDays({ context, query })).toEqual({ ok: true, value: [] });
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='alerts.weekly_report'").get()).toEqual({ count: 0 });
        expect(f.native.prepare('SELECT COUNT(*) AS count FROM measure_metrics_partition').get()).toEqual({ count: 0 });
        expect(await worker.processOne()).toEqual({ kind: 'idle' });
        await worker.stop({});
    } finally { f.close(); }
});

it('cancels a never-settling capability at the injected 25 second deadline before storing data', async () => {
    const f = fixture({});
    try {
        let entered!: () => void;
        const started = new Promise<void>(resolve => { entered = resolve; });
        // The real host races plugin execution against AbortSignal; this double preserves that contract.
        f.invokeCapability.mockImplementation((_input, options) => {
            const aborted = new Promise<Outcome<never>>(resolve => {
                options!.signal!.addEventListener('abort', () => resolve({ ok: false,
                    error: { code: 'cancelled', message: 'Fixture cancelled', retryable: false } }), { once: true });
            });
            entered();
            return Promise.race([new Promise<never>(() => {}), aborted]);
        });
        const reporting = f.binding();
        value({ result: await reporting.enqueue({ context, request }) });
        const worker = workers({ fixture: f, reporting }), attempt = worker.processOne();
        await started;
        expect(f.timers).toHaveLength(1);
        expect(f.timers[0]!.delayMs).toBe(25000);
        f.advance({ ms: 25000 });
        f.timers[0]!.callback();
        expect(await attempt).toMatchObject({ kind: 'completed', state: 'retry' });
        expect(f.invokeCapability.mock.calls[0]![1]!.signal!.aborted).toBe(true);
        expect(f.timers[0]!.cancel).toHaveBeenCalledOnce();
        expect(await reporting.repo.readDays({ context, query })).toEqual({ ok: true, value: [] });
        expect(f.native.prepare('SELECT COUNT(*) AS count FROM measure_metrics_partition').get()).toEqual({ count: 0 });
        await worker.stop({});
    } finally { f.close(); }
});

it('denies a forged reporting idempotency key at worker authorization without invoking the capability', async () => {
    const f = fixture({});
    try {
        const reporting = f.binding();
        const jobs = createSqlJobRepo({ database: f.unit, clock: f.clock, ids: f.ids, retryPolicy: formRetryPolicy });
        const receipt = value({ result: await jobs.enqueue({ context, job: { ...reportingJob({ context, request }), idempotencyKey: 'forged' } }) });
        const worker = workers({ fixture: f, reporting });
        expect(await worker.processOne()).toEqual({ kind: 'completed', state: 'denied', jobId: receipt.jobId });
        expect(f.host.invokeCapability).not.toHaveBeenCalled();
        expect(await reporting.repo.readDays({ context, query })).toEqual({ ok: true, value: [] });
        await worker.stop({});
    } finally { f.close(); }
});

it('seeds one occurrence for two distinct successful campaign syncs and leaves leads explicitly unavailable', async () => {
    const f = fixture({});
    try {
        const reporting = f.binding();
        value({ result: await reporting.sync({ context, request }) });
        value({ result: await reporting.sync({ context, request: { ...request, syncId: 'sync-2' } }) });
        expect(f.invokeCapability).toHaveBeenCalledTimes(2);
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='alerts.weekly_report'").get()).toEqual({ count: 1 });
        const read = value({ result: await reporting.results({ context, query: { pluginId: request.pluginId,
            connectionId: request.connectionId, accountId: request.accountId, days: request.input.days } }) });
        expect(read.campaigns[0]!.verifiedLeads).toEqual({ status: 'unavailable', reason: 'not_implemented' });
        expect(read.workspaceUnattributed).toEqual({ status: 'unavailable', reason: 'not_implemented' });
    } finally { f.close(); }
});

/** Leads-owned aggregate fake; the SQL/memory semantics live in features/leads' shared port suite. */
function cohortReader(result?: Awaited<ReturnType<LeadsService['readCohort']>>) {
    return vi.fn<LeadsService['readCohort']>().mockResolvedValue(result ?? { ok: true, value: { counts: [], unattributed: 0 } });
}
const resultsQuery = { pluginId: request.pluginId, connectionId: request.connectionId, accountId: request.accountId };

it('reads the creation cohort for Los Angeles local days across the DST transition', async () => {
    const f = fixture({});
    try {
        const days = { start: '2026-03-08', end: '2026-03-09' };
        const observed = metricBatchSchema.parse({ ...batch, timezone: 'America/Los_Angeles', days, rows: [{ ...batch.rows[0], day: days.start }] });
        const readCohort = cohortReader({ ok: true, value: { counts: [{ vendorCampaignId: 'campaign-1', count: 3 }, { vendorCampaignId: 'lead-only', count: 1 }], unattributed: 1 } });
        const reporting = f.binding({ leads: { readCohort } });
        value({ result: await reporting.repo.append({ context, batch: observed, request: { ...request, input: { grain: 'campaign', days } } }) });
        const signal = new AbortController().signal;
        const read = value({ result: await reporting.results({ context, query: { ...resultsQuery, days } }, { signal }) });
        expect(readCohort.mock.calls).toEqual([[{ context, pluginId: request.pluginId, accountId: request.accountId,
            createdAt: { start: Date.parse('2026-03-08T08:00:00Z'), end: Date.parse('2026-03-09T07:00:00Z') } }, expect.objectContaining({ signal })]]);
        expect(read.campaigns.map(row => [row.campaign.vendorCampaignId, row.verifiedLeads])).toEqual([
            ['campaign-1', { status: 'available', count: 3 }], ['lead-only', { status: 'available', count: 1 }],
        ]);
        expect(read.workspaceUnattributed).toEqual({ status: 'available', count: 1 });
        expect(read.attributionModel).toBe('last_paid_touch_30d.v1');
    } finally { f.close(); }
});

it('returns explicit zero for a requested campaign absent from the cohort reader', async () => {
    const f = fixture({});
    try {
        const reporting = f.binding({ leads: { readCohort: cohortReader() } });
        value({ result: await reporting.repo.append({ context, request, batch }) });
        const read = value({ result: await reporting.results({ context, query: { ...resultsQuery, days: batch.days } }) });
        expect(read.campaigns[0]!.verifiedLeads).toEqual({ status: 'available', count: 0 });
        expect(read.workspaceUnattributed).toEqual({ status: 'available', count: 0 });
    } finally { f.close(); }
});

it('keeps vendor metrics but makes lead cells unavailable with the reader failure code', async () => {
    const f = fixture({});
    try {
        const readCohort = cohortReader({ ok: false, error: { code: 'limit_exceeded', message: 'Leads operation limit_exceeded', retryable: false } });
        const reporting = f.binding({ leads: { readCohort } });
        value({ result: await reporting.repo.append({ context, request, batch }) });
        const read = value({ result: await reporting.results({ context, query: { ...resultsQuery, days: batch.days } }) });
        expect(readCohort).toHaveBeenCalledTimes(1);
        expect(read.campaigns[0]).toMatchObject({ metrics: batch.rows[0]!.metrics, verifiedLeads: { status: 'unavailable', reason: 'limit_exceeded' } });
        expect(read.workspaceUnattributed).toEqual({ status: 'unavailable', reason: 'limit_exceeded' });
    } finally { f.close(); }
});

it('locates local midnights across DST and every UTC offset, and refuses invalid timezones', () => {
    expect(localDayStart({ day: '2026-03-08', timezone: 'America/Los_Angeles' })).toBe(Date.parse('2026-03-08T08:00:00Z'));
    expect(localDayStart({ day: '2026-03-09', timezone: 'America/Los_Angeles' })).toBe(Date.parse('2026-03-09T07:00:00Z'));
    expect(localDayStart({ day: '2026-10-03', timezone: 'Pacific/Kiritimati' })).toBe(Date.parse('2026-10-02T10:00:00Z'));
    expect(localDayStart({ day: '2026-10-03', timezone: 'Etc/GMT+12' })).toBe(Date.parse('2026-10-03T12:00:00Z'));
    expect(localDayStart({ day: '2026-10-03', timezone: 'UTC' })).toBe(Date.parse('2026-10-03T00:00:00Z'));
    expect(localDayStart({ day: '2026-10-03', timezone: 'Not/A_Zone' })).toBeNull();
});

it('keeps not_implemented when no leads reader is bound', async () => {
    const f = fixture({});
    try {
        const reporting = f.binding();
        value({ result: await reporting.repo.append({ context, request, batch }) });
        const read = value({ result: await reporting.results({ context, query: { ...resultsQuery, days: batch.days } }) });
        expect(read.workspaceUnattributed).toEqual({ status: 'unavailable', reason: 'not_implemented' });
    } finally { f.close(); }
});

it('does not seed weekly reports for a successful account-grain sync', async () => {
    const f = fixture({});
    try {
        const account = metricBatchSchema.parse({ ...batch, grain: 'account', mapping: { ...batch.mapping,
            grains: { account: batch.mapping.grains.campaign } }, rows: [{ ...batch.rows[0], entity: { grain: 'account' } }] });
        f.invokeCapability.mockResolvedValue({ ok: true, value: account });
        value({ result: await f.binding().sync({ context, request: { ...request, input: { ...request.input, grain: 'account' } } }) });
        expect(f.native.prepare('SELECT COUNT(*) AS count FROM job').get()).toEqual({ count: 0 });
    } finally { f.close(); }
});

it('observes seed enqueue failure while preserving the committed sync success', async () => {
    const f = fixture({});
    try {
        f.native.exec("CREATE TRIGGER fixture_enqueue_failure BEFORE INSERT ON job BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
        expect(await f.binding().sync({ context, request })).toEqual({ ok: true, value: { syncId: request.syncId, status: 'stored' } });
        expect(f.native.prepare('SELECT COUNT(*) AS count FROM measure_metrics_partition').get()).toEqual({ count: 1 });
        expect(f.events).toContainEqual({ operation: 'server.alerts.weekly_seed', outcome: 'unavailable',
            correlationId: context.correlationId, traceId: context.traceId, runId: context.runId });
    } finally { f.close(); }
});

it('exposes scoped results and replay-safe campaign refresh through the shared tool catalog', async () => {
    const f = fixture({});
    try {
        const reporting = f.binding({ leads: { readCohort: cohortReader() } });
        value({ result: await reporting.repo.append({ context, request, batch }) });
        const confirmations = createMemoryConfirmationExchange({ clock: f.clock, ids: f.ids, async recordAnswer() { return { ok: true, value: undefined }; } });
        const services = { reporting, confirmations, campaigns: createMemoryCampaignRepo({}), safety: createMemorySafetyRepo({ clock: f.clock, ids: f.ids, ownerTimezone: 'UTC' }) };
        const definitions = value({ result: await buildOmToolDefinitions({ context, services }) });
        const hits = value({ result: listOmTools({ definitions, clock: f.clock, query: 'campaign results attributed unattributed enquiries', limit: 1 }) }).items;
        expect(hits).toMatchObject([{ name: 'om_measure_results' }]);
        expect(hits[0]?.description).toMatch(/attributed.*unattributed/i);
        // The account stop must be findable from plain requests in the assistant's ranked search.
        const ranked = createMemoryCatalog(definitions.map(toOmCommand).map(command => ({ id: command.id, description: command.description ?? '',
            keywords: (command.metadata as ToolMetadata | undefined)?.search?.keywords ?? '' })));
        for (const query of ['halt all ads on the ad account', 'pause or stop all ads', 'emergency stop campaign']) {
            expect(ranked.search({ query }, { limit: 5 }).map(hit => hit.id)).toContain('om_halt_account');
        }
        const results = definitions.find(tool => tool.name === 'om_measure_results')!;
        const refresh = definitions.find(tool => tool.name === 'om_measure_refresh')!;
        expect(results.policy).toBe('read');
        expect(refresh.policy).toBe('write');
        expect(refresh.ownerOnly).toBeUndefined();
        expect(refresh.ownerRoute).toBeUndefined();
        const resultQuery = { pluginId: request.pluginId, connectionId: request.connectionId, accountId: request.accountId, days: batch.days };
        const signal = new AbortController().signal;
        expect(await results.invoke({ context, input: { query: resultQuery }, signal })).toMatchObject({ ok: true, value: {
            columns: ['campaign', 'spendMicros', 'impressions', 'clicks', 'conversions', 'leads'],
            rows: [{ campaign: 'campaign-1', spendMicros: '9007199254740993', impressions: '10', clicks: null, leads: 0 }],
            query: resultQuery, campaigns: [{ verifiedLeads: { status: 'available', count: 0 } }], workspaceUnattributed: { status: 'available', count: 0 },
        } });
        const foreign = { ...context, scope: { ...context.scope, workspaceId: 'other-workspace' } };
        expect(await results.invoke({ context: foreign, input: { query: resultQuery }, signal })).toMatchObject({ ok: true, value: { campaigns: [], currency: null } });
        const call = { context, input: { query: resultQuery }, signal };
        const first = value({ result: await refresh.invoke(call) });
        expect(first).toMatchObject({ status: 'enqueued' });
        expect(await refresh.invoke(call)).toMatchObject({ ok: true, value: { ...first as object, status: 'existing' } });
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='measure.sync_metrics'").get()).toEqual({ count: 1 });
        const stored = f.native.prepare("SELECT payload FROM job WHERE operation='measure.sync_metrics'").get() as { payload: string };
        expect(JSON.parse(stored.payload).payload).toEqual({ ...request, syncId: createHash('sha256').update(JSON.stringify([request.pluginId, request.connectionId, request.accountId, batch.days.start, batch.days.end, Math.floor(now / 300000)])).digest('hex'), input: { grain: 'campaign', days: batch.days } });
        expect(f.host.invokeCapability).not.toHaveBeenCalled();
        expect(await refresh.invoke({ ...call, input: { query: { ...resultQuery, days: { start: '2026-10-01', end: '2026-11-02' } } } }))
            .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(results.parse({ input: { query: { ...resultQuery, days: { start: '2026-10-01', end: '2026-11-02' } } } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    } finally { f.close(); }
});

it('refresh refuses an unavailable report before card or enqueue', async () => {
    const f = fixture({});
    const preflight = vi.spyOn(f.host, 'preflightCapability').mockResolvedValue({
        ok: false, error: { code: 'forbidden', retryable: false, message: 'Admitted read-only capability required' },
    });
    try {
        const confirmations = createMemoryConfirmationExchange({ ...f, async recordAnswer() { return { ok: true, value: undefined }; } });
        const services = { reporting: f.binding(), confirmations, campaigns: createMemoryCampaignRepo({}), safety: createMemorySafetyRepo({ ...f, ownerTimezone: 'UTC' }) };
        const tools = createOmTools({ ...f, confirmations, authorize: () => ({ ok: true, value: undefined }),
            definitions: ({ context }) => buildOmToolDefinitions({ context, services }) });
        const { grain: _grain, ...resultsQuery } = query;
        const call = { name: 'om_measure_refresh', operationId: 'refresh-unavailable', input: { query: resultsQuery } };
        expect(await tools.dispatch({ context, call })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(preflight).toHaveBeenCalledExactlyOnceWith({ context, pluginId: request.pluginId, capabilityId: 'report.metrics.v1',
            connection: { connectionId: request.connectionId, accountId: request.accountId }, input: request.input }, { signal: expect.any(AbortSignal) });
        expect(await tools.card({ context, operationId: call.operationId })).toEqual({ ok: true, value: null });
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='measure.sync_metrics'").get()).toEqual({ count: 0 });
        expect(f.invokeCapability).not.toHaveBeenCalled();
    } finally { f.close(); }
});


it('coalesces refreshes within one five-minute slot and creates a new job in the next', async () => {
    const f = fixture({});
    try {
        const { syncId: _syncId, ...refresh } = request;
        const reporting = f.binding();
        const first = value({ result: await reporting.enqueue({ context, request: refresh }) });
        f.advance({ ms: 299999 });
        expect(await reporting.enqueue({ context, request: refresh })).toEqual({ ok: true, value: { ...first, status: 'existing' } });
        f.advance({ ms: 1 });
        const next = value({ result: await reporting.enqueue({ context, request: refresh }) });
        expect(next.status).toBe('enqueued'); expect(next.jobId).not.toBe(first.jobId);
        expect(f.native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='measure.sync_metrics'").get()).toEqual({ count: 2 });
    } finally { f.close(); }
});

it('maps a skipped reporting date to the same boundary as the following date', () => {
    const timezone = 'Pacific/Apia';
    const transition = Date.parse('2011-12-30T10:00:00Z');
    expect(localDayStart({ day: '2011-12-30', timezone })).toBe(transition);
    expect(localDayStart({ day: '2011-12-31', timezone })).toBe(transition);
    expect(localDayStart({ day: '2011-12-29', timezone })).toBe(Date.parse('2011-12-29T10:00:00Z'));
    expect(localDayStart({ day: 'invalid', timezone })).toBeNull();
});
