import { observeFailureCause } from '../failure-detail.js';
/** Carries out recorded erasure requests on the existing jobs outbox: one job per request, one phase per
 * run. Payloads, logs and errors hold request IDs only. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { idSchema } from '@open-marketing/contracts';
import type { CallContext, CallOptions, ClockPort, IdPort, ObserverPort, Outcome, UnitOfWork } from '@open-marketing/contracts';
import { createSqlJobRepo, jobTenant, type ClaimedJob, type Completion, type JobRepoPort, type JobRequest } from '@open-marketing/jobs';
import { createSqlPrivacyRepo, phases, type ErasureRequest, type PrivacyRepoPort, type PrivacyService } from '@open-marketing/privacy';
import { formRetryPolicy } from './forms.js';

export const privacyHandler = 'privacy.advance';
/** `after` names a finished job that left its request unfinished, so its successor gets a new key. */
export const privacyPayloadSchema = z.strictObject({ requestId: idSchema, after: idSchema.optional() });
const shortestDelayMs = 60_000;
const longestDelayMs = 24 * 60 * 60 * 1000;
const chainLimit = 1000;

export function privacyJob(required: { context: CallContext; requestId: string; after?: string }): JobRequest {
    const { context, requestId, after } = required;
    const operationId = createHash('sha256')
        .update(JSON.stringify([privacyHandler, context.scope.ownerId, context.scope.workspaceId, requestId, after ?? ''])).digest('hex');
    return { handler: privacyHandler, operationId, idempotencyKey: privacyHandler + ':' + operationId,
        argumentsDigest: operationId, payload: { requestId, ...(after ? { after } : {}) } };
}

type Store = { unit: UnitOfWork; clock: ClockPort; ids: IdPort };
function jobRepo(required: Store): JobRepoPort {
    return createSqlJobRepo({ database: required.unit, clock: required.clock, ids: required.ids, retryPolicy: formRetryPolicy });
}

/** Queue a newly recorded request; `unit` is the session that records it. */
export async function queueErasure(required: Store & { context: CallContext; requestId: string }, optional?: CallOptions): Promise<Outcome<void>> {
    const queued = await jobRepo(required).enqueue({ context: required.context, job: privacyJob(required) }, optional);
    return queued.ok ? { ok: true, value: undefined } : queued;
}

/** A waiting job is left alone. One that ended, or was leased when the process died, is never claimed
 * again, so the request gets a successor keyed by it.
 * @complexity One enqueue and one read per earlier job of this request, at most 1000. */
async function resumeOne(required: Store & { context: CallContext; requestId: string }): Promise<boolean> {
    const repo = jobRepo(required);
    let after: string | undefined;
    for (let hop = 0; hop < chainLimit; hop++) {
        const queued = await repo.enqueue({ context: required.context, job: privacyJob({ ...required, after }) });
        if (!queued.ok) return false;
        if (queued.value.status === 'enqueued') return true;
        const job = await repo.outbox.get({ tenantId: jobTenant(required), id: queued.value.jobId });
        if (job?.state === 'pending' || job?.state === 'retry') return true;
        after = queued.value.jobId;
    }
    return false;
}

function report(required: { observer: ObserverPort; context: CallContext; operation: string; outcome: string }): void {
    try { required.observer.observe({ operation: required.operation, outcome: required.outcome,
        correlationId: required.context.correlationId, traceId: required.context.traceId }); }
    catch { /* Diagnostics cannot change durable work. */ }
}

/** False once the worker is stopping. */
async function resumePage(required: Parameters<typeof resumeErasures>[0] & { requestIds: readonly string[] }): Promise<boolean> {
    for (const requestId of required.requestIds) {
        if (!required.running()) return false;
        const queued = await resumeOne({ ...required, requestId }).catch(error =>
            observeFailureCause({ ...required, operation: 'server.privacy.resume', error }, { classOnly: true }));
        if (queued === false) report({ ...required, operation: 'server.privacy.resume.' + requestId, outcome: 'unavailable' });
    }
    return true;
}

/** Queue every unfinished request at start, including ones recorded before requests were queued. A failure
 * is reported by request ID and tried again at the next start. Never throws.
 * @complexity Pages of 100 requests, one at a time; stops between requests once `running` is false. */
export async function resumeErasures(required: Store & { context: CallContext; observer: ObserverPort; running(): boolean }): Promise<void> {
    const repo = createSqlPrivacyRepo({ unitOfWork: required.unit });
    let after: string | undefined;
    do {
        const page = await repo.listUnfinished({ context: required.context, limit: 100, ...(after ? { afterRequestId: after } : {}) }).catch(error =>
            observeFailureCause({ ...required, operation: 'server.privacy.resume', error }, { classOnly: true }));
        if (!page) return;
        if (!page.ok) return report({ ...required, operation: 'server.privacy.resume', outcome: 'unavailable' });
        if (!await resumePage({ ...required, requestIds: page.value.requestIds })) return;
        after = page.value.next;
    } while (after);
}

type Claim = { claim: ClaimedJob; privacy: Pick<PrivacyService, 'advance'>; repo: Pick<PrivacyRepoPort, 'get'>;
    outbox: JobRepoPort['outbox']; clock: ClockPort; observer: ObserverPort };

/** Run one phase, then finish the job or defer it. A deferral refunds the attempt, so an unfinished request
 * is never given up and never counts as a failed job. */
export async function advanceErasureClaim(required: Claim, optional?: CallOptions): Promise<Outcome<boolean>> {
    const { context, job, lease } = required.claim;
    const { requestId } = privacyPayloadSchema.parse(job.payload);
    const step = await runStep({ ...required, context, requestId }, optional);
    const now = required.clock.now({});
    const settled = await required.outbox.complete({ id: lease.id, tenantId: lease.tenantId, token: lease.leaseToken!, now }, completionFor({ step, now }));
    return { ok: true, value: settled };
}

type Step = { done: true } | { done: false; moved: boolean; requestedAt?: number };

/** A missing or completed request has nothing left to do. */
async function runStep(required: Claim & { context: CallContext; requestId: string }, optional?: CallOptions): Promise<Step> {
    const { context, requestId } = required;
    const before = await required.repo.get({ context, requestId }, optional).catch(error =>
        observeFailureCause({ ...required, operation: 'server.privacy.read', error }, { classOnly: true }));
    if (!before?.ok) return { done: false, moved: false };
    if (!before.value || before.value.status === 'complete') return { done: true };
    return runPhase({ ...required, before: before.value }, optional);
}

async function runPhase(required: Claim & { context: CallContext; requestId: string; before: ErasureRequest }, optional?: CallOptions): Promise<Step> {
    const { before, context, requestId } = required;
    const after = await required.privacy.advance({ context, requestId }, optional).catch(error =>
        observeFailureCause({ ...required, operation: 'server.privacy.advance', error }, { classOnly: true }));
    const request = after?.ok ? after.value : undefined;
    if (after) report({ ...required, operation: 'server.privacy.advance.' + requestId, outcome: request?.status ?? 'unavailable' });
    if (request?.status === 'complete') return { done: true };
    return { done: false, moved: !!request && movedForward({ before, after: request }), requestedAt: before.requestedAt };
}

function movedForward(required: { before: ErasureRequest; after: ErasureRequest }): boolean {
    return phases.indexOf(required.after.phase) > phases.indexOf(required.before.phase);
}

/** A new phase runs straight away; a request only moves forward, so that happens a fixed number of times.
 * Otherwise the delay grows with the request's age, from a minute to a day. */
function completionFor(required: { step: Step; now: number }): Completion {
    const { step, now } = required;
    if (step.done) return { state: 'succeeded' };
    if (step.moved) return { state: 'deferred', until: now + 1 };
    const age = now - (step.requestedAt ?? now);
    return { state: 'deferred', until: now + Math.min(longestDelayMs, Math.max(shortestDelayMs, age)) };
}
