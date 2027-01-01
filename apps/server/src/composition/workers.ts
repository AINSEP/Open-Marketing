import type { Reporter } from '../observability/evidence.js';
import { readReportingCooldown } from '../storage/reporting-job-store.js';
import { privateCause } from '../failure-detail.js';
/** One bounded host loop over the existing jobs outbox, with acceptance registered before start. */
import { noteClaims, timedJob, type JobReason, type JobResult, type ReasonedJobHandler } from '../observability/jobs.js';
import type { Timing } from '../observability/timing.js';
import { createSerialPump } from '@jini-ai/infra/events/outbox';
import type { SchedulerPort } from '@jini-ai/daemon/scheduler';
import type { bindOrganicSchedules } from './organic-schedules.js';
import { organicReviewHandler, reviewJob, scheduleKey } from './organic-schedule-types.js';
import { z } from 'zod';
import { haltStopRequestSchema, idSchema, parseBoundary } from '@open-marketing/contracts';
import type { AppError, CallContext, ClockPort, HaltStopPermit, HaltStopRequest, IdPort, ObserverPort, Outcome, UnitOfWork } from '@open-marketing/contracts';
import { appendJobEvidence, createJobHandlerRegistry, createJobService, createSqlJobRepo, createSqlOutboxStore, enqueueInlineJob, failureCompletion, retryDelay, JobStoreError, type ClaimedJob, type Completion, type JobRepoPort, type JobHandler, type JobHandlerRegistry, type JobRequest, type ProcessResult } from '@open-marketing/jobs';
import { digestArguments } from '@open-marketing/safety';
import { createSqlLeadsRepo } from '@open-marketing/leads';
import { leadAlertJob, leadAlertPayloadSchema, publishLeadAlert } from '../alerts/new-lead.js';
import { metricSyncRequestSchema, type ConversionDeliveryOutcome } from '@open-marketing/measure';
import type { AccountDispatchLockPort, HaltReceipt, SafetyService } from '@open-marketing/safety';
import { formJobDigest, formRetryPolicy, type bindForms } from './forms.js';
import { advanceErasureClaim, privacyHandler, privacyJob, privacyPayloadSchema, resumeErasures } from './privacy-jobs.js';
import { createSqlPrivacyRepo, type PrivacyService } from '@open-marketing/privacy';
import type { CreativeToolBinding } from '../om-tool-types.js';
import { localFailure } from './local-auth.js';
import { reportingJob, type bindReporting } from './reporting.js';
import { reportingFailureEvent } from './sync-health.js';
import type { EgressAttempt } from './egress-lane.js';
import type { bindAgentPluginBackends } from './agent-plugin-backends.js';
import type { bindBudgetPause } from './budget-pause.js';
import type { TextErasure } from './text-erasure.js';
import { budgetPauseJob, budgetPausePayloadSchema } from '../alerts/index.js';
import { ALERT_EVALUATION_INTERVAL_MS, alertEvaluationJob, alertEvaluationPayloadSchema, enqueueAlertEvaluation, evaluateAlerts, alertEmailJob, alertEmailPayloadSchema, dispatchAlertEmail,
    appendAlerts, resolveAlertSender, weeklyReportJob, weeklyReportPayloadSchema, generateWeeklyReport, type AlertEmailDependencies } from '../alerts/index.js';

const idlePollMs = 5000;
const mediaPollMs = 60_000;

/** A clock correction can put an idle deadline farther away than the whole rest period. */
function resting({ now, until, interval }: { now: number; until: number; interval: number }): boolean {
    return now < until && until - now <= interval;
}
/** Short, because a newly queued job waits up to this long after an idle look. */
const idleOutboxTicks = 3;
const payloadSchema = z.strictObject({ publicationId: idSchema, submissionId: idSchema });
const formJobSchema = z.strictObject({ handler: z.literal('forms.accept'), operationId: idSchema, idempotencyKey: idSchema,
    argumentsDigest: z.string().regex(/^[a-f0-9]{64}$/), payload: payloadSchema });
const creativePayloadSchema = z.strictObject({ generationId: idSchema });
const creativeJobSchema = z.strictObject({ handler: z.literal('creative.generate'), operationId: idSchema, idempotencyKey: idSchema,
    argumentsDigest: z.string().regex(/^[a-f0-9]{64}$/), payload: creativePayloadSchema });
const stopPayloadSchema = z.strictObject({ pluginId: idSchema, request: haltStopRequestSchema });
const stopJobSchema = z.strictObject({ handler: z.literal('agent-plugin.halt-stop'), operationId: idSchema, idempotencyKey: idSchema,
    argumentsDigest: z.string().regex(/^[a-f0-9]{64}$/), payload: stopPayloadSchema });
const alertJobSchema = z.strictObject({ handler: z.literal('alerts.evaluate'), operationId: idSchema, idempotencyKey: idSchema,
    argumentsDigest: z.string().regex(/^[a-f0-9]{64}$/), payload: alertEvaluationPayloadSchema });
const emailJobSchema = z.strictObject({ handler: z.literal('alerts.email'), operationId: idSchema, idempotencyKey: idSchema,
    argumentsDigest: z.string().regex(/^[a-f0-9]{64}$/), payload: alertEmailPayloadSchema });
const reportingJobSchema = z.strictObject({ handler: z.literal('measure.sync_metrics'), operationId: idSchema, idempotencyKey: idSchema,
    argumentsDigest: z.string().regex(/^[a-f0-9]{64}$/), payload: metricSyncRequestSchema });
const conversionPayloadSchema = z.strictObject({ subjectId: idSchema, eventId: idSchema, deliveryId: idSchema, grantId: idSchema.optional() });
const conversionJobSchema = z.strictObject({ handler: z.literal('measure.conversion'), operationId: idSchema, idempotencyKey: idSchema,
    argumentsDigest: z.string().regex(/^[a-f0-9]{64}$/), payload: conversionPayloadSchema });
const weeklyJobSchema = z.strictObject({ handler: z.literal('alerts.weekly_report'), operationId: idSchema, idempotencyKey: idSchema,
    argumentsDigest: z.string().regex(/^[a-f0-9]{64}$/), payload: weeklyReportPayloadSchema });
const leadAlertJobSchema = formJobSchema.extend({ handler: z.literal('alerts.new_lead'), payload: leadAlertPayloadSchema });
const budgetPauseJobSchema = formJobSchema.extend({ handler: z.literal('alerts.pause'), payload: budgetPausePayloadSchema });
const organicJobSchema = formJobSchema.extend({ handler: z.literal(organicReviewHandler), payload: scheduleKey });
const privacyJobSchema = formJobSchema.extend({ handler: z.literal(privacyHandler), payload: privacyPayloadSchema });
const jobSchema = z.discriminatedUnion('handler', [privacyJobSchema, formJobSchema, creativeJobSchema, stopJobSchema, alertJobSchema, emailJobSchema, reportingJobSchema, conversionJobSchema, weeklyJobSchema, organicJobSchema, leadAlertJobSchema, budgetPauseJobSchema]);
/** Every job kind this worker can run. */
export const jobKinds: readonly string[] = jobSchema.options.map(option => option.shape.handler.value);
type ConversionDispatch = ReturnType<ReturnType<typeof bindAgentPluginBackends>['conversions']>['dispatch'];
/** Jobs validates the durable envelope; this binding owns handler payloads, IDs and local scope. */
function decode(required: { job: JobRequest; context: CallContext; expectedContext: CallContext }) {
    const job = jobSchema.parse(required.job);
    if (required.context.scope.ownerId !== required.expectedContext.scope.ownerId || required.context.scope.workspaceId !== required.expectedContext.scope.workspaceId) throw new Error('Worker scope mismatch');
    checkJobIdentity({ job, context: required.context });
    return job;
}
/** Handler-specific identities are closed; creative reloads and checks its durable digest again. */
function checkJobIdentity(required: { job: z.infer<typeof jobSchema>; context: CallContext }): void {
    const job = required.job;
    switch (job.handler) {
        // A3 conversionJob checks identity against the leased row before any effect.
        case 'measure.conversion': return;
        case privacyHandler: return checkJobIdentityMatch({ job, expected: privacyJob({ context: required.context, ...job.payload }) });
        case organicReviewHandler: return checkJobIdentityMatch({ job, expected: reviewJob({ key: job.payload }) });
        case 'measure.sync_metrics': return checkJobIdentityMatch({ job, expected: reportingJob({ context: required.context, request: job.payload }) });
        case 'alerts.new_lead': return checkJobIdentityMatch({ job, expected: leadAlertJob({ context: required.context, ...job.payload }) });
        case 'alerts.pause': return checkJobIdentityMatch({ job, expected: budgetPauseJob({ context: required.context, payload: job.payload }) });
        case 'alerts.weekly_report': return checkJobIdentityMatch({ job, expected: weeklyReportJob({ context: required.context, ...job.payload }) });
        case 'alerts.email': {
            const expected = alertEmailJob({ context: required.context, payload: job.payload });
            return checkJobIdentityMatch({ job, expected });
        }
        case 'alerts.evaluate': {
            const expected = alertEvaluationJob({ context: required.context, slot: job.payload.slot });
            return checkJobIdentityMatch({ job, expected });
        }
        case 'agent-plugin.halt-stop':
            if (job.operationId !== job.payload.request.operationId || job.idempotencyKey !== 'halt-stop:' + job.operationId
                || job.argumentsDigest !== stopJobDigest({ payload: job.payload })) throw new Error('Stop worker identity mismatch');
            return;
        case 'creative.generate':
            if (job.operationId !== job.payload.generationId || job.idempotencyKey !== 'creative:' + job.operationId) throw new Error('Creative worker identity mismatch');
            return;
        case 'forms.accept':
            if (job.operationId !== job.payload.submissionId || job.idempotencyKey !== job.payload.submissionId || formJobDigest(job.payload) !== job.argumentsDigest) throw new Error('Forms worker identity mismatch');
            return;
        default: { const exhaustive: never = job; throw new Error('Unknown worker job: ' + exhaustive); }
    }
}
/** Scoped jobs must match the identity reconstructed from their parsed payload. O(1). */
function checkJobIdentityMatch(required: { job: JobRequest; expected: JobRequest }): void {
    const { job, expected } = required;
    if (job.operationId !== expected.operationId || job.idempotencyKey !== expected.idempotencyKey
        || job.argumentsDigest !== expected.argumentsDigest) throw new Error('Worker identity mismatch');
}
function observe(required: { observer: ObserverPort; context: CallContext; outcome: string; cause?: { error: unknown } }): void {
    try { required.observer.observe({ operation: 'server.forms.worker', outcome: required.outcome,
        correlationId: required.context.correlationId, traceId: required.context.traceId, runId: required.context.runId,
        ...(required.cause ? privateCause({ observer: required.observer, ...required.cause }) : {}) }); }
    catch { /* Diagnostics cannot change a durable acknowledgement. */ }
}
const reportingCooldownEvent = 'reporting.cooldown';

type ReadReportingCooldown = (required: { tenantId: string; event: string; pluginId: string; accountId: string }) => Promise<number>;
/** Job evidence distinguishes account pressure from ordinary per-job retry backoff. */
async function runReportingClaim(required: {
    claim: ClaimedJob; reporting: Pick<ReturnType<typeof bindReporting>, 'sync'>; outbox: JobRepoPort['outbox'];
    unit: UnitOfWork; clock: ClockPort; observer: ObserverPort; readReportingCooldown: ReadReportingCooldown;
}, options?: Parameters<JobHandler['handle']>[1]): Promise<Outcome<boolean> & { readonly error?: JobReason }> {
    const { claim: { context, job, lease }, reporting, outbox, clock, unit } = required;
    const request = metricSyncRequestSchema.parse(job.payload);
    const fence = { id: lease.id, tenantId: lease.tenantId, token: lease.leaseToken! };
    const storedUntil = await required.readReportingCooldown({ tenantId: lease.tenantId, event: reportingCooldownEvent,
        pluginId: request.pluginId, accountId: request.accountId });
    const beforeDispatch = clock.now({});
    if (storedUntil > beforeDispatch) {
        const settled = await outbox.complete({ ...fence, now: beforeDispatch }, { state: 'deferred', until: storedUntil });
        return { ok: true, value: settled };
    }
    const live = await outbox.beginDispatch({ ...fence, now: beforeDispatch });
    if (!live || clock.now({}) >= lease.leaseExpiresAt!) return localFailure({ code: 'conflict', message: 'Reporting lease is stale' });
    const egress: EgressAttempt = { reachedWire: false, refused: false };
    const result = await reporting.sync({ context, request, egress }, options).catch(error => {
        observe({ ...required, context, outcome: 'reconcile', cause: { error } });
        return null;
    });
    if (result) observe({ ...required, context, outcome: result.ok ? 'metrics_stored' : result.error.code });
    const now = clock.now({});
    const until = egress.cooldownUntil ?? 0;
    if (egress.reachedWire && until > now) {
        const saved = await appendJobEvidence({ database: unit, clock, context, jobId: lease.id, event: reportingCooldownEvent, evidence: { until } });
        if (!saved.ok) return saved;
    }
    const completion = reportingCompletion({ result, egress, now, attempt: lease.attempts, until });
    const recorded = await recordFailure({ database: unit, clock, context, jobId: lease.id, result, egress, completion });
    if (!recorded.ok) return recorded;
    const settled = await outbox.complete({ ...fence, now: clock.now({}) }, completion);
    return { ok: true, value: settled, ...fetchReason({ result, completion }) };
}

/** What the fetch answered, for the job record. A wait for the platform's limit is not a failure. */
function fetchReason({ result, completion }: { result: Outcome<unknown> | null; completion: Completion }): { error?: JobReason } {
    if (result?.ok || completion.state === 'deferred') return {};
    return { error: result?.error ?? { code: 'unavailable', message: 'The fetch stopped before it gave a reason. Try again.' } };
}

/** A refusal before anything was sent is this computer's own, not the platform refusing access. */
function failureCode(required: { result: Outcome<unknown> | null; egress: EgressAttempt }): AppError['code'] {
    const code = required.result && !required.result.ok ? required.result.error.code : 'unavailable';
    return code === 'forbidden' && !required.egress.reachedWire ? 'conflict' : code;
}

/** Keep why a fetch did not succeed, so the person can be told. A local deferral is not a failure. */
function recordFailure(required: Omit<Parameters<typeof appendJobEvidence>[0], 'event' | 'evidence'> & {
    result: Outcome<unknown> | null; egress: EgressAttempt; completion: Completion;
}) {
    const { result, egress, completion, ...job } = required;
    if (result?.ok || completion.state === 'deferred') return Promise.resolve({ ok: true as const, value: undefined });
    return appendJobEvidence({ ...job, event: reportingFailureEvent, evidence: { code: failureCode({ result, egress }) } });
}

/** Only an admission refusal before egress can refund the claimed attempt. */
function reportingCompletion(required: { result: Outcome<unknown> | null; egress: EgressAttempt; now: number; attempt: number; until: number }): Completion {
    const { result, egress, now, attempt, until } = required;
    if (result?.ok) return { state: 'succeeded' };
    const code = result?.error.code;
    if (code === 'limit_exceeded' && egress.refused && !egress.reachedWire)
        return { state: 'deferred', until: until > now ? until : now + retryDelay({ attempt, policy: formRetryPolicy }) };
    const retry = ['unavailable', 'expired', 'cancelled', 'limit_exceeded'].includes(code ?? '');
    const kind = retry ? 'transient' : 'permanent';
    const completion = failureCompletion({ kind: result ? kind : 'unknown', attempt, now, policy: formRetryPolicy, idempotent: false });
    return code === 'limit_exceeded' && completion.state === 'retry'
        ? { ...completion, availableAt: Math.max(completion.availableAt, until) } : completion;
}

/** Register at most twelve inert handlers in order; throw before polling if registration fails.
 * Unbound email fails permanently without quota reservation; each handler retains its retry policy.
 * @complexity O(1) time and space: at most twelve entries, no I/O until dispatch. */
function registerWorkers(required: Parameters<typeof createFormWorkers>[0] & { registry: JobHandlerRegistry; outbox: JobRepoPort['outbox'];
    claimOf: ReturnType<typeof noteClaims>['claimOf'] }): void {
    const { alerts, halt, creative, reporting, organicSchedules } = required;
    const { privacy } = required;
    const entries: (ReasonedJobHandler & { name: string })[] = [
        ...(privacy ? [{ name: privacyHandler, handle: claimOnly,
            handleClaim: (claim: ClaimedJob, options?: Parameters<JobHandler['handle']>[1]) =>
                advanceErasureClaim({ claim, privacy, repo: createSqlPrivacyRepo({ unitOfWork: required.unit }), outbox: required.outbox,
                    clock: required.clock, observer: required.observer }, options),
        }] : []),
        ...(organicSchedules ? [{ name: organicReviewHandler, async handle(input: Parameters<JobHandler['handle']>[0]): Promise<JobResult> {
            const result = await organicSchedules.offerReview({ context: input.context, key: scheduleKey.parse(input.job.payload) });
            return result.ok ? { kind: 'success' } : { kind: 'failure', classification: 'unknown', error: result.error };
        } }] : []),
        { name: 'forms.accept', async handle(input): Promise<JobResult> {
            const payload = payloadSchema.parse(input.job.payload);
            const result = await required.forms.accept({ context: input.context, ...payload });
            observe({ ...required, context: input.context, outcome: result.ok ? 'accepted' : result.error.code });
            return result.ok ? { kind: 'success' } : { kind: 'failure', classification: result.error.code === 'unavailable' ? 'transient' : 'permanent', error: result.error };
        } },
        ...(reporting ? [{ name: 'measure.sync_metrics', handle: claimOnly,
            handleClaim: (claim: ClaimedJob, options?: Parameters<JobHandler['handle']>[1]) =>
                runReportingClaim({ ...required, claim, reporting, readReportingCooldown: input => readReportingCooldown({ ...input, unit: required.unit }) }, options),
        }, { name: 'alerts.weekly_report', async handle(input: Parameters<JobHandler['handle']>[0]): Promise<JobResult> {
            const payload = weeklyReportPayloadSchema.parse(input.job.payload);
            const result = await generateWeeklyReport({ ...required, context: input.context, ...payload, results: reporting.results });
            observe({ ...required, context: input.context, outcome: result.ok ? 'weekly_report_stored' : result.error.code });
            return result.ok ? { kind: 'success' } : { kind: 'failure', classification: result.error.code === 'unavailable' ? 'transient' : 'permanent', error: result.error };
        } }] : []),
        { name: 'alerts.new_lead', async handle(input): Promise<JobResult> {
            const payload = leadAlertPayloadSchema.parse(input.job.payload);
            const leads = createSqlLeadsRepo({ unitOfWork: required.unit });
            const result = await publishLeadAlert({ context: input.context, ...payload, get: leads.get,
                append: notice => appendAlerts({ ...required, ...notice }) });
            return result.ok ? { kind: 'success' } : { kind: 'failure', classification: result.error.retryable ? 'transient' : 'permanent', error: result.error };
        } },
        { name: 'alerts.email', async handle(input): Promise<JobResult> {
            try {
                const result = await dispatchAlertEmail({ ...required, context: input.context, payload: alertEmailPayloadSchema.parse(input.job.payload) });
                const outcome = result.ok ? 'email_dispatched' : result.errorCode === 'not_implemented' ? 'sender_not_bound' : 'email_failed';
                observe({ observer: required.observer, context: input.context, outcome });
                return result.ok ? { kind: 'success' } : { kind: 'failure', classification: result.unknown ? 'unknown' : 'permanent',
                    error: { code: result.errorCode, message: result.message } };
            } catch (error) {
                observe({ observer: required.observer, context: input.context, outcome: 'email_unknown' });
                // A thrown send settles as unknown, and the job record keeps what was thrown.
                throw error;
            }
        } },
        ...(required.budgetPause ? [{ name: 'alerts.pause', async handle(input: Parameters<JobHandler['handle']>[0]): Promise<JobResult> {
            const email = await alertSender({ ...required, context: input.context });
            const result = await required.budgetPause!.run({ context: input.context, payload: budgetPausePayloadSchema.parse(input.job.payload), operationId: input.job.operationId, email });
            observe({ ...required, context: input.context, outcome: result.ok ? 'budget_pause_checked' : result.error.code });
            return result.ok ? { kind: 'success' } : { kind: 'failure', classification: result.error.code === 'unavailable' ? 'transient' : 'permanent', error: result.error };
        } }] : []),
        ...(alerts ? [{ name: 'alerts.evaluate', async handle(input: Parameters<JobHandler['handle']>[0]): Promise<JobResult> {
            const payload = alertEvaluationPayloadSchema.parse(input.job.payload);
            const email = await alertSender({ ...required, context: input.context });
            const intervalMs = alerts.intervalMs ?? ALERT_EVALUATION_INTERVAL_MS;
            const currentSlot = Math.floor(required.clock.now({}) / intervalMs);
            const work = { ...required, context: input.context, intervalMs };
            // Missed slots have no historical evidence. Only the current slot's job reads live data.
            const result = payload.slot < currentSlot ? await enqueueAlertEvaluation({ ...work, slot: currentSlot })
                : await evaluateAlerts({ ...work, ...payload, sources: alerts.sources, email });
            return result.ok ? { kind: 'success' } : { kind: 'failure', classification: result.error.code === 'unavailable' ? 'transient' : 'permanent', error: result.error };
        } }] : []),
        ...(halt ? [{ name: 'agent-plugin.halt-stop', async handle(input: Parameters<JobHandler['handle']>[0]): Promise<JobResult> {
            const result = await halt.dispatch({ context: input.context, payload: stopPayloadSchema.parse(input.job.payload) });
            observe({ ...required, context: input.context, outcome: result.ok ? 'halt_stop_dispatched' : result.error.code });
            // No acknowledgement here establishes remote readback. Never retry uncertain stop writes.
            return stopCompletion({ result });
        } }] : []),
        ...(creative ? [{ name: 'creative.generate', async handle(input: Parameters<JobHandler['handle']>[0]): Promise<JobResult> {
            const payload = creativePayloadSchema.parse(input.job.payload);
            const result = await creative.dispatchQueued({ context: input.context, ...payload, operationId: input.job.operationId, argumentsDigest: input.job.argumentsDigest });
            observe({ ...required, context: input.context, outcome: result.ok ? 'creative_dispatched' : result.error.code });
            return result.ok ? { kind: 'success' } : { kind: 'failure', classification: result.error.code === 'cancelled' ? 'permanent' : 'unknown', error: result.error };
        } }] : []),
    ];
    for (const entry of entries) {
        const registered = required.registry.register({ name: entry.name, handler: { ...timedJob({ name: entry.name, handler: { handle: entry.handle, handleClaim: entry.handleClaim } }, { job: required.jobSpan, claimOf: required.claimOf }), async dispose() {} } });
        if (!registered.ok) throw new Error('Worker registration failed: ' + entry.name);
    }
    registerConversion(required);
}
/** Register a lease-owning conversion handler only when its committed evidence loader is bound.
 * A3 owns dispatch-start, consent and completion; no ordinary transport may send this job.
 * @complexity O(1) time/space registration; one bounded load and dispatch per claim. */
function registerConversion(required: Pick<Parameters<typeof registerWorkers>[0], 'conversions' | 'observer' | 'jobSpan' | 'registry' | 'claimOf'>): void {
    const { conversions } = required;
    if (!conversions) return;
    const handler: ReasonedJobHandler = {
        handle: claimOnly,
        async handleClaim(claim, options) {
            const { subjectId, eventId, deliveryId, grantId } = conversionPayloadSchema.parse(claim.job.payload);
            const { scope, correlationId, traceId } = claim.context;
            const context = { scope, correlationId, traceId, serviceId: 'om-conversion-worker' };
            const loaded = await conversions.load({ context, subjectId, eventId, ...(grantId === undefined ? {} : { grantId }) }, options);
            if (!loaded.ok) {
                observe({ observer: required.observer, context: claim.context, outcome: loaded.error.code });
                return loaded;
            }
            const result = await conversions.dispatch({ context, ...loaded.value, deliveryId,
                claim: { jobId: claim.lease.id, leaseToken: claim.lease.leaseToken! } }, options);
            observe({ observer: required.observer, context: claim.context, outcome: result.ok ? 'conversion_dispatched' : result.error.code });
            return result.ok ? { ...result, ...unsentReason({ outcome: result.value }) } : result;
        },
    };
    const registered = required.registry.register({ name: 'measure.conversion', handler: {
        ...timedJob({ name: 'measure.conversion', handler }, { job: required.jobSpan, claimOf: required.claimOf }), async dispose() {} } });
    if (!registered.ok) throw new Error('Worker registration failed: measure.conversion');
}
/** Timer-free creation and registration; admission stays scoped to enabled handlers, stop cancels scheduling,
 * awaits the sole active attempt and disposes the registry before SQLite may close.
 * @example const workers = createFormWorkers({...}); workers.start({}); await workers.stop({});
 * @complexity One job per 250ms tick; one active attempt, no buffer or parallel root transactions. Unknown outcomes reconcile. */
export function createFormWorkers(required: {
    unit: UnitOfWork; clock: ClockPort; ids: IdPort; observer: ObserverPort; context: CallContext;
    creative?: Pick<CreativeToolBinding, 'dispatchQueued' | 'service'>;
    halt?: Pick<ReturnType<typeof bindAgentPluginHaltJobs>, 'dispatch'>;
    alerts?: Pick<Parameters<typeof evaluateAlerts>[0], 'sources'> & { intervalMs?: number };
    alertEmail?: AlertEmailDependencies;
    budgetPause?: Pick<ReturnType<typeof bindBudgetPause>, 'run'>;
    reporting?: Pick<ReturnType<typeof bindReporting>, 'sync' | 'results'>;
    conversions?: {
        dispatch: ConversionDispatch;
        load(required: Pick<Parameters<ConversionDispatch>[0], 'context'> & Omit<z.infer<typeof conversionPayloadSchema>, 'deliveryId'>,
            optional?: Parameters<ConversionDispatch>[1]): Promise<Outcome<Omit<Parameters<ConversionDispatch>[0], 'context' | 'claim' | 'deliveryId'>>>;
    };
    organicSchedules?: Pick<ReturnType<typeof bindOrganicSchedules>, 'offerReview'>;
    privacy?: Pick<PrivacyService, 'advance'>;
    textErasure?: Pick<TextErasure, 'advance'>;
    reporter?: Reporter;
    collectMediaBlobs?(options?: { reporter?: Reporter }): Promise<void>;
    forms: Pick<ReturnType<typeof bindForms>, 'accept'>; schedule: SchedulerPort['schedule'];
    jobSpan?: Timing['job'];
}) {
    const registry = createJobHandlerRegistry({ reporter: required.reporter, maxHandlers: 12, maxActive: 1 });
    const repo = createSqlJobRepo({ database: required.unit, clock: required.clock, ids: required.ids, retryPolicy: formRetryPolicy });
    const claims = noteClaims({ dispatcher: registry, clock: required.clock });
    registerWorkers({ ...required, registry, outbox: claims.noteOutbox({ outbox: repo.outbox }), claimOf: claims.claimOf });
    const service = createJobService({ repo, dispatcher: claims.dispatcher, clock: required.clock, ids: required.ids, retryPolicy: formRetryPolicy,
        authorization: { async authorize(input) {
            try { const job = decode({ ...input, expectedContext: required.context });
                return { ok: true, value: { allowed: workerEnabled({ handler: job.handler, privacy: !!required.privacy, creative: !!required.creative, halt: !!required.halt, alerts: !!required.alerts, reporting: !!required.reporting, conversions: !!required.conversions, organic: !!required.organicSchedules, budgetPause: !!required.budgetPause }) } };
            } catch { /* An undecodable job cannot establish dispatch authority. */ return { ok: true, value: { allowed: false } }; }
        } },
    }, { observer: required.observer });
    /** Retain the binding's raw process result; the service owns dispatch-result translation. */
    async function processOne(): Promise<ProcessResult> {
        const result = await service.processOne({ worker: { workerId: 'server-worker' } });
        if (!result.ok) throw new JobStoreError({ code: result.error.code, message: result.error.message });
        return result.value;
    }
    let running = false;
    let creativeCursor: string | undefined;
    let creativeIdleUntil = 0;
    let textErasureIdleUntil = 0;
    let mediaGcDueAt = 0;
    let outboxRestTicks = 0;
    let resuming: Promise<void> = Promise.resolve();
    /** Looking for work writes (recovery and claim), so the pump rests about a second after finding none.
     * Counted in ticks: a frozen or stepped-back clock must not stop the pump. */
    async function pollOutbox(): Promise<void> {
        if (outboxRestTicks > 0) { outboxRestTicks -= 1; return; }
        if ((await processOne()).kind === 'idle') outboxRestTicks = idleOutboxTicks;
    }
    /** One due operation and one projection per tick; keep pagination across ticks, including empty outbox ticks.
     * @complexity O(1) bounded service calls; no second queue or concurrent worker. */
    async function pollCreative(): Promise<void> {
        if (!required.creative || resting({ now: required.clock.now({}), until: creativeIdleUntil, interval: idlePollMs })) return;
        const result = await required.creative.service.pollDue({ context: required.context,
            request: { leaseOwner: 'creative:' + required.context.traceId, leaseMs: 60000, limit: 1, ...(creativeCursor ? { cursor: creativeCursor } : {}) } });
        if (!result.ok) {
            observe({ ...required, outcome: 'creative_poll_' + result.error.code });
            creativeIdleUntil = required.clock.now({}) + idlePollMs;
            return;
        }
        creativeCursor = result.value.reconcileCursor ?? undefined;
        // Each poll opens several transactions, so wait when nothing was due and no page is left.
        if (!result.value.claimed && !creativeCursor) creativeIdleUntil = required.clock.now({}) + idlePollMs;
    }
    /** One page a turn while an erasure is due, so other work keeps moving. A failure waits like an empty poll. */
    async function pollTextErasure(): Promise<void> {
        if (!required.textErasure || resting({ now: required.clock.now({}), until: textErasureIdleUntil, interval: idlePollMs })) return;
        try {
            if (await required.textErasure.advance({ context: required.context })) return;
        } catch (error) { observe({ ...required, outcome: 'text_erasure_unavailable', cause: { error } }); }
        textErasureIdleUntil = required.clock.now({}) + idlePollMs;
    }
    // A periodic read advances already-approved purges even when the Library is idle.
    async function pollMediaGc(): Promise<void> {
        const now = required.clock.now({});
        if (!required.collectMediaBlobs || resting({ now, until: mediaGcDueAt, interval: mediaPollMs })) return;
        mediaGcDueAt = now + mediaPollMs;
        try { await required.collectMediaBlobs({ reporter: required.reporter }); }
        catch (error) { observe({ ...required, outcome: 'media_gc_unavailable', cause: { error } }); }
    }
    // Reuse Jini's serial cadence while preserving OM's durable job leases and retry semantics.
    const pump = createSerialPump({ scheduler: { schedule: input => ({ cancel: required.schedule(input) }) },
        intervalMs: 250, callback: async () => { await pollOutbox(); await pollCreative(); await pollTextErasure(); await pollMediaGc(); } },
    { onError: cause => observe({ ...required, outcome: 'unavailable', cause }) });
    return {
        processOne,
        start(_input: Record<string, never>): Outcome<void> {
            if (running) return localFailure({ code: 'conflict', message: 'Worker already started' });
            running = true;
            pump.start({});
            // In the background so a long backlog never delays readiness; stop awaits it.
            if (required.privacy) resuming = resumeErasures({ ...required, running: () => running });
            return { ok: true, value: undefined };
        },
        async stop(_input: Record<string, never>): Promise<Outcome<void>> {
            running = false;
            await resuming;
            await pump.stop({});
            const disposed = await registry.dispose({});
            return disposed.ok ? { ok: true, value: undefined } : disposed;
        },
    };
}
/** The alert email sender when alert emails are set up; a broken one never stops in-app alerts. */
async function alertSender(required: { context: CallContext; unit: UnitOfWork; alertEmail?: AlertEmailDependencies }): Promise<{ senderConnectionId: string } | undefined> {
    if (!required.alertEmail) return undefined;
    const sender = await resolveAlertSender({ context: required.context, unit: required.unit, agentPluginState: required.alertEmail.agentPluginState });
    return sender.ok && sender.value ? { senderConnectionId: sender.value.connectionId } : undefined;
}
function workerEnabled(required: { handler: z.infer<typeof jobSchema>['handler']; creative: boolean; halt: boolean; alerts: boolean; reporting: boolean; conversions: boolean; organic: boolean; budgetPause: boolean; privacy: boolean }): boolean {
    switch (required.handler) {
        case 'forms.accept': return true;
        case privacyHandler: return required.privacy;
        case 'alerts.new_lead':
        case 'alerts.email': return true;
        case 'creative.generate': return required.creative;
        case 'agent-plugin.halt-stop': return required.halt;
        case 'alerts.evaluate': return required.alerts;
        case 'alerts.pause': return required.budgetPause;
        case 'measure.sync_metrics': return required.reporting;
        case 'alerts.weekly_report': return required.reporting;
        case 'measure.conversion': return required.conversions;
        case organicReviewHandler: return required.organic;
        default: { const exhaustive: never = required.handler; return exhaustive; }
    }
}
/** The registry wants a plain route for claimed jobs too; nothing sends one there. */
async function claimOnly(): Promise<JobResult> {
    return { kind: 'failure', classification: 'unknown', error: { code: 'conflict', message: 'This job only runs from the job queue.' } };
}
/** A conversion can be settled without reaching the platform; the job record says why. */
function unsentReason({ outcome }: { outcome: ConversionDeliveryOutcome }): { error?: JobReason } {
    if (outcome.status === 'delivered') return {};
    if (outcome.status === 'not_sent') return { error: { code: outcome.reason, message: 'The conversion was not sent to the platform.' } };
    return { error: { code: 'unavailable', message: 'The platform did not confirm the conversion. Check the platform before sending it again.' } };
}
/** A transport ACK or uncertain readback cannot complete a stop job as observed success. */
function stopCompletion(required: { result: Outcome<unknown> }): JobResult {
    if (!required.result.ok) return { kind: 'failure', classification: 'unknown', error: required.result.error };
    const observed = z.union([z.object({ status: z.literal('stopped') }),
        z.object({ status: z.literal('succeeded'), observedState: z.literal('disabled') })]).safeParse(required.result.value);
    return observed.success ? { kind: 'success' } : { kind: 'failure', classification: 'unknown',
        error: { code: 'unconfirmed', message: 'The platform did not confirm the campaign stopped. Check it on the ad platform.' } };
}
function stopJobDigest(required: { payload: z.infer<typeof stopPayloadSchema> }): string {
    const result = digestArguments({ arguments: required.payload });
    if (!result.ok) throw new Error('Invalid stop job digest');
    return result.value;
}

/** Commit local halt, then pause every verified connected/admitted stop target before replying.
 * Each stop is first recorded as a leased outbox job (crash-safe, never replayed), dispatched inline
 * under the account barrier with a fresh permit, and settled from readback. The receipt's remoteStatus
 * reports that outcome; with no bound backend or no deployed campaign it stays pending.
 * Queue DTOs contain only IDs/digests.
 * @example const halt = bindAgentPluginHaltJobs({ ...ports, targets, stop });
 * @complexity <=5 vendor targets, <=100 entity IDs each, sequential; one existing outbox, no new scheduler.
 */
export function bindAgentPluginHaltJobs(required: {
    unit: UnitOfWork; clock: ClockPort; ids: IdPort; observer: ObserverPort; accountLocks: AccountDispatchLockPort;
    safety: Pick<SafetyService, 'haltAccount' | 'authorizeHaltStop'>;
    targets(input: { context: CallContext; receipt: HaltReceipt }): Promise<Outcome<readonly z.infer<typeof stopPayloadSchema>[]>>;
    stop(input: { context: CallContext; pluginId: string; permit: HaltStopPermit }): Promise<Outcome<unknown>>;
}) {
    async function dispatch(input: { context: CallContext; payload: z.infer<typeof stopPayloadSchema> }): Promise<Outcome<unknown>> {
        const parsed = parseBoundary({ schema: stopPayloadSchema, input: input.payload });
        if (!parsed.ok) return parsed;
        const lock = await required.accountLocks.acquire({ purpose: 'dispatch', context: input.context, accountId: parsed.value.request.adAccountId });
        if (!lock.ok) return lock;
        try {
            const context = { scope: input.context.scope, serviceId: 'om-halt-worker', correlationId: input.context.correlationId, traceId: input.context.traceId };
            const permit = await required.safety.authorizeHaltStop({ context, request: parsed.value.request });
            if (!permit.ok) return permit;
            return await required.stop({ context: { ...input.context, principal: { kind: 'service', serviceId: context.serviceId } }, pluginId: parsed.value.pluginId, permit: permit.value });
        } finally {
            const released = await required.accountLocks.release({ lockId: lock.value.lockId });
            if (!released.ok) throw new Error('Stop account barrier release failed');
        }
    }
    return {
        async halt(input: Parameters<SafetyService['haltAccount']>[0]): Promise<Outcome<HaltReceipt>> {
            const halted = await required.safety.haltAccount(input);
            if (!halted.ok) return halted;
            const planned = await plannedStops({ ...required, context: input.context, receipt: halted.value });
            if (!planned.ok) return planned;
            if (!planned.value.length) return halted;
            const confirmed: boolean[] = [];
            for (const payload of planned.value) {
                const stopped = await stopNow({ ...required, dispatch, context: input.context, payload });
                if (!stopped.ok) return stopped;
                confirmed.push(stopped.value);
            }
            return { ok: true, value: { ...halted.value, remoteStatus: remoteStopStatus({ confirmed }) } };
        },
        dispatch,
    };
}
/** Validate host stop targets against the committed halt before any outbox write. */
async function plannedStops(required: Pick<Parameters<typeof bindAgentPluginHaltJobs>[0], 'targets'> & { context: CallContext; receipt: HaltReceipt }): Promise<Outcome<readonly z.infer<typeof stopPayloadSchema>[]>> {
    const targets = await required.targets({ context: required.context, receipt: required.receipt });
    if (!targets.ok) return targets;
    const parsed = parseBoundary({ schema: z.array(stopPayloadSchema).max(5), input: targets.value });
    if (!parsed.ok) return parsed;
    if (!parsed.value.every(payload => matchesHalt({ receipt: required.receipt, request: payload.request })))
        return localFailure({ code: 'forbidden', message: 'Stop target differs from committed halt' });
    if (new Set(parsed.value.map(payload => payload.pluginId)).size !== parsed.value.length)
        return localFailure({ code: 'invalid_input', message: 'Duplicate vendor stop target' });
    return parsed;
}
/** Record one stop as a leased job, dispatch it once inline and settle it from readback.
 * An existing record is never dispatched again; an unconfirmed stop settles as reconcile.
 * @returns true only when the plugin readback confirms the pause. */
async function stopNow(required: { unit: UnitOfWork; clock: ClockPort; ids: IdPort; context: CallContext; payload: z.infer<typeof stopPayloadSchema>;
    dispatch(input: { context: CallContext; payload: z.infer<typeof stopPayloadSchema> }): Promise<Outcome<unknown>> }): Promise<Outcome<boolean>> {
    const { payload } = required;
    const claim = await enqueueInlineJob({ database: required.unit, clock: required.clock, ids: required.ids, context: required.context, leaseMs: 120_000,
        job: { handler: 'agent-plugin.halt-stop', operationId: payload.request.operationId, idempotencyKey: 'halt-stop:' + payload.request.operationId,
            argumentsDigest: stopJobDigest({ payload }), payload } });
    if (!claim.ok) return claim;
    if (claim.value.kind !== 'inserted') return { ok: true, value: false };
    const outbox = createSqlOutboxStore({ database: required.unit });
    const { id, tenantId, leaseToken } = claim.value.job;
    const fence = { id, tenantId, token: leaseToken!, now: required.clock.now({}) };
    if (!await outbox.beginDispatch(fence)) return { ok: true, value: false };
    const result = await required.dispatch({ context: required.context, payload }).catch(() => localFailure<never>({ message: 'Stop outcome unconfirmed' }));
    const confirmed = stopCompletion({ result }).kind === 'success';
    const settled = await outbox.complete({ ...fence, now: required.clock.now({}) }, { state: confirmed ? 'succeeded' : 'reconcile' });
    return { ok: true, value: confirmed && settled };
}
/** Every target confirmed is stopped; some is partial; none confirmed is unknown, never stopped. */
function remoteStopStatus(required: { confirmed: readonly boolean[] }): HaltReceipt['remoteStatus'] {
    const count = required.confirmed.filter(Boolean).length;
    if (count === required.confirmed.length) return 'stopped';
    return count ? 'partial' : 'unknown';
}
function matchesHalt(required: { receipt: HaltReceipt; request: HaltStopRequest }): boolean {
    return required.request.haltId === required.receipt.haltId && required.request.haltEpoch === required.receipt.epoch && required.request.adAccountId === required.receipt.adAccountId;
}
