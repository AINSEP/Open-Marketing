/** Canonical reporting uses the admitted host and the existing metrics tables/jobs outbox. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { callContextSchema, parseBoundary } from '@open-marketing/contracts';
import type { CallContext, CallOptions, ClockPort, IdPort, ObserverPort, Outcome, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { createSqlJobRepo, type JobReceipt, type JobRequest } from '@open-marketing/jobs';
import { campaignResults, createSqlMetricsRepo, metricSyncRequestSchema, syncMetrics, type CampaignResultsQuery, type MetricSyncReceipt, type MetricSyncRequest, type VerifiedLeadCountsPort } from '@open-marketing/measure';
import type { LeadsService } from '@open-marketing/leads';
import { digestArguments } from '@open-marketing/safety';
import type { HttpEffects } from '../inbound/http.js';
import type { EgressAttempt } from './egress-lane.js';
import type { bindAgentPluginBackends } from './agent-plugin-backends.js';
import { formRetryPolicy } from './forms.js';
import { localFailure } from './local-auth.js';
import { adDays, adResults, readAdPlan } from './ad-results.js';
import { bindReportingAccount } from './reporting-account.js';
import { enqueueWeeklyReport, weeklyReportSlot } from '../alerts/jobs.js';
import { reportingDayStart as localDayStart } from './local-calendar.js';
import type { CredentialSqlPort } from '@open-marketing/credentials';
import { readSyncProblems } from './sync-health.js';

export { reportingDayStart as localDayStart } from './local-calendar.js';

const enqueueSchema = z.strictObject({ context: callContextSchema, request: metricSyncRequestSchema.extend({ syncId: metricSyncRequestSchema.shape.syncId.optional() }) });

/** Frozen attribution counted by creation time in the account's local days, through one leads-owned
 * SQL aggregate: spam excluded, erased/disqualified counted, workspace-wide unattributed bucket.
 * Requested campaigns start at explicit zero; lead-only campaigns are kept. Failures pass through.
 * @complexity One bounded aggregate read; O(requested + returned campaigns), each <=5,000.
 */
async function leadCohort(required: { leads?: Pick<LeadsService, 'readCohort'>; query: Parameters<VerifiedLeadCountsPort['cohort']>[0] }, options?: CallOptions): ReturnType<VerifiedLeadCountsPort['cohort']> {
    if (!required.leads) return localFailure({ code: 'not_implemented', message: 'Verified lead counts not bound' });
    const { query } = required;
    const start = localDayStart({ day: query.days.start, timezone: query.timezone });
    const end = localDayStart({ day: query.days.end, timezone: query.timezone });
    if (start === null || end === null) return localFailure({ code: 'unavailable', message: 'Lead cohort timezone unavailable' });
    const read = await required.leads.readCohort({ context: query.context, pluginId: query.pluginId, accountId: query.accountId, createdAt: { start, end } }, options);
    if (!read.ok) return read;
    const counts = new Map(query.campaigns.map(campaign => [campaign.vendorCampaignId, 0]));
    for (const row of read.value.counts) counts.set(row.vendorCampaignId, row.count);
    return { ok: true, value: { unattributed: read.value.unattributed, counts: [...counts].map(([vendorCampaignId, count]) =>
        ({ campaign: { pluginId: query.pluginId, accountId: query.accountId, vendorCampaignId }, count })) } };
}

/** Pure scoped refresh identity, shared by enqueue and worker authorization.
 * A new syncId requests another observation; changed arguments under the same ID conflict.
 * Throws only for an unhashable request; callers validate the bounded request first.
 * @complexity O(request bytes), bounded IDs and one <=31-day request.
 * @example reportingJob({ context, request })
 */
export function reportingJob(required: { context: CallContext; request: MetricSyncRequest }): JobRequest {
    const { context, request } = required;
    const operationId = createHash('sha256').update(JSON.stringify([context.scope.ownerId, context.scope.workspaceId, request.syncId])).digest('hex');
    const digest = digestArguments({ arguments: request });
    if (!digest.ok) throw new Error('Invalid reporting job digest');
    return { handler: 'measure.sync_metrics', operationId, idempotencyKey: 'measure.sync_metrics:' + operationId,
        argumentsDigest: digest.value, payload: request };
}

/** Run work under the shared injected 25-second deadline and always release its timer.
 * The work owns its typed outcome and rejects late responses before accepting effects/evidence.
 * @example withDeadline({ schedule, work: ({ signal }) => read({ signal }) }, options)
 * @complexity O(1) timer/signal resources plus the bounded caller work.
 */
export async function withDeadline<T>(required: {
    schedule: HttpEffects['schedule']; work: (input: { signal: AbortSignal }) => Promise<Outcome<T>>;
}, options?: CallOptions): Promise<Outcome<T>> {
    const controller = new AbortController();
    const cancel = required.schedule({ delayMs: 25000, callback: () => controller.abort() });
    const signal = options?.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    try { return await required.work({ signal }); }
    finally { cancel(); }
}

function syncProblemReader(required: Omit<Parameters<typeof readSyncProblems>[0], 'context'>) {
    return (input: { context: CallContext }, options?: CallOptions) => readSyncProblems({ ...required, ...input }, options);
}

/** Inert composition: enqueue explicit refreshes, then sync through current host admission.
 * Dependencies own SQL, time, observation and scheduling; no capability or credential is cached.
 * Missing hosts and capability refusals remain typed failures, never empty/zero observations.
 * @complexity One outbox enqueue or capability call plus bounded atomic metrics append.
 * @example const reporting = bindReporting({ database, unit, host, clock, ids, observer, schedule }, { leads });
 * await reporting.enqueue({ context, request });
 */
export function bindReporting(required: {
    database: SqlSession; unit: UnitOfWork; host: Pick<ReturnType<typeof bindAgentPluginBackends>, 'invokeCapability' | 'preflightCapability'> | undefined;
    clock: ClockPort; ids: IdPort; observer: ObserverPort; schedule: HttpEffects['schedule'];
}, optional?: { leads?: Pick<LeadsService, 'readCohort'>; accounts?: Omit<Parameters<typeof bindReportingAccount>[0], 'ids'>; connections?: CredentialSqlPort }) {
    const repo = createSqlMetricsRepo({ database: required.database }, { observer: required.observer });
    const jobs = createSqlJobRepo({ database: required.unit, clock: required.clock, ids: required.ids, retryPolicy: formRetryPolicy });
    return {
        repo,
        /** Accounts whose results cannot be fetched; absent without account bindings and saved connections. */
        syncProblems: optional?.accounts && optional.connections && syncProblemReader({ unit: required.unit,
            db: optional.connections, bindings: optional.accounts.bindings }),
        defaultAccount: optional?.accounts && bindReportingAccount({ ...optional.accounts, ids: required.ids }),
        /** Interactive callers check the worker's eligibility before a card or outbox enqueue. */
        preflight(input: { context: CallContext; query: CampaignResultsQuery; grain?: 'campaign' | 'ad' }, options?: CallOptions): Promise<Outcome<void>> {
            if (!required.host) return Promise.resolve(localFailure({ code: 'unavailable', message: 'Reporting host unavailable' }));
            const { pluginId, connectionId, accountId, days } = input.query;
            return required.host.preflightCapability({ context: input.context, pluginId, capabilityId: 'report.metrics.v1',
                connection: { connectionId, accountId }, input: { grain: input.grain ?? 'campaign', days } }, options);
        },
        /** Join persisted vendor evidence with the bounded creation-date cohort.
         * @example reporting.results({ context, query }) */
        results(input: { context: CallContext; query: CampaignResultsQuery }, options?: CallOptions) {
            return campaignResults({ ...input, repo, clock: required.clock, leads: {
                cohort: (query, callOptions) => leadCohort({ query, leads: optional?.leads }, callOptions),
            } }, { ...options, observer: required.observer });
        },
        adDays(input: Pick<Parameters<typeof adDays>[0], 'context' | 'query' | 'offset' | 'totalsOffset'>, options?: CallOptions) {
            return adDays({ ...input, repo }, options);
        },
        adResults(input: Pick<Parameters<typeof adResults>[0], 'context' | 'query'>, options?: CallOptions) {
            return adResults({ ...input, repo, leads: optional?.leads, lookup: (key, callOptions) => readAdPlan({ ...key, unit: required.unit }, callOptions) }, options);
        },
        /** Validate before constructing durable identity; absent syncId coalesces one five-minute
         * refresh slot using the injected clock. Explicit scheduled sync IDs keep their replay/conflict rules. */
        async enqueue(input: { context: CallContext; request: Omit<MetricSyncRequest, 'syncId'> & { syncId?: string } }, options?: CallOptions): Promise<Outcome<JobReceipt>> {
            const parsed = parseBoundary({ schema: enqueueSchema, input });
            if (!parsed.ok) return parsed;
            const request = parsed.value.request;
            const syncId = request.syncId ?? createHash('sha256').update(JSON.stringify([request.pluginId,
                request.connectionId, request.accountId, ...(request.input.grain === 'campaign' ? [] : [request.input.grain]), request.input.days.start, request.input.days.end,
                Math.floor(required.clock.now({}) / 300000)])).digest('hex');
            return jobs.enqueue({ context: parsed.value.context, job: reportingJob({ context: parsed.value.context, request: { ...request, syncId } }) }, options);
        },
        /** Abort at 25 s inside the 30 s job lease; host execution honors the signal and
         * syncMetrics rejects late responses before append. Always release the injected timer. */
        async sync(input: { context: CallContext; request: MetricSyncRequest; egress?: EgressAttempt }, options?: CallOptions): Promise<Outcome<MetricSyncReceipt>> {
            return withDeadline({ schedule: required.schedule, work: async ({ signal }) => {
                const result = await syncMetrics({ context: input.context, request: input.request, repo, clock: required.clock, report: (call, callOptions) => {
                    if (!required.host) return Promise.resolve(localFailure({ code: 'unavailable', message: 'Reporting host unavailable' }));
                    return required.host.invokeCapability({ ...call, context: input.context, pluginId: input.request.pluginId, capabilityId: 'report.metrics.v1', egress: input.egress }, callOptions);
                } }, { ...options, signal, observer: required.observer });
                if (result.ok && input.request.input.grain === 'campaign') {
                    const { pluginId, connectionId, accountId } = input.request;
                    const seeded = await enqueueWeeklyReport({ ...required, context: input.context,
                        target: { pluginId, connectionId, accountId }, slot: weeklyReportSlot({ now: required.clock.now({}) }) });
                    try { required.observer.observe({ operation: 'server.alerts.weekly_seed', outcome: seeded.ok ? 'scheduled' : seeded.error.code,
                        correlationId: input.context.correlationId, traceId: input.context.traceId, runId: input.context.runId }); }
                    catch { /* Metrics already committed; diagnostics must not repeat the vendor read. */ }
                }
                return result;
            } }, options);
        },
    };
}
