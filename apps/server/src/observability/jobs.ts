/** One `job.run` span around each background handler, labelled with its fixed job kind. */
import type { ClockPort, Outcome } from '@open-marketing/contracts';
import type { ClaimedJob, Completion, JobDispatchPort, JobHandler, JobRepoPort, TransportResult } from '@open-marketing/jobs';
import type { SchedulerPlugin } from '../composition/scheduler.js';
import type { JobClaim, Timing } from './timing.js';

/** Named through the plugin port, so only the scheduler's own files import its service package. */
type RoutineHandler = ReturnType<SchedulerPlugin['createReminderHandler']>;

/** Why a job did not succeed: a stable code and our own short words. Never answers, contact data or a reply body. */
export type JobReason = { readonly code: string; readonly message: string };
/** A failed result has to say why, so the job record can. */
export type JobResult = Extract<TransportResult, { kind: 'success' }>
    | (Extract<TransportResult, { kind: 'failure' }> & { readonly error: JobReason });
type RunOptions = Parameters<JobHandler['handle']>[1];
/** A job handler as this server writes it. The job registry gets the same result without the reason. */
export type ReasonedJobHandler = {
    handle(input: Parameters<JobHandler['handle']>[0], options?: RunOptions): Promise<JobResult>;
    handleClaim?(claim: ClaimedJob, options?: RunOptions): Promise<Outcome<unknown> & { readonly error?: JobReason }>;
};

/** A handler that settles its own claim answers "stored", even when what it stored is a failure. */
const failedStates: ReadonlySet<Completion['state']> = new Set(['failed', 'denied', 'reconcile', 'retry']);

/** Only the claim knows how long a job was due before a worker took it, and which try this is.
 * The worker runs one job at a time, so the latest claim is the one being handled. */
export function noteClaims({ dispatcher, clock }: { dispatcher: JobDispatchPort; clock: ClockPort }) {
    let latest: (JobClaim & { operationId: string; jobId: string; settled?: Completion['state'] }) | undefined;
    const noted: JobDispatchPort = { ...dispatcher,
        async dispatchClaim(claim, options) {
            latest = { operationId: claim.job.operationId, jobId: claim.lease.id, attempt: claim.lease.attempts,
                waitMs: Math.max(0, clock.now({}) - claim.lease.availableAt),
                ...(claim.lease.traceparent ? { traceparent: claim.lease.traceparent } : {}) };
            return await dispatcher.dispatchClaim?.(claim, options) ?? { ok: true, value: null };
        } };
    const claimOf = ({ operationId }: { operationId: string }) => latest?.operationId === operationId ? latest : undefined;
    return { dispatcher: noted, claimOf,
        /** The same outbox, noting how the claim being handled was settled. */
        noteOutbox: ({ outbox }: { outbox: JobRepoPort['outbox'] }): JobRepoPort['outbox'] => ({ ...outbox,
            async complete(fence, completion) {
                const applied = await outbox.complete(fence, completion);
                if (applied && latest?.jobId === fence.id) latest.settled = completion.state;
                return applied;
            } }) };
}

/** The job registry reads a strict result, so the reason is recorded here and not passed on. */
function transportResult({ result }: { result: JobResult }): TransportResult {
    return result.kind === 'success' ? result : { kind: result.kind, classification: result.classification };
}

function untimed({ handler }: { handler: ReasonedJobHandler }): Pick<JobHandler, 'handle' | 'handleClaim'> {
    const claim = handler.handleClaim;
    return { handle: async (input, options) => transportResult({ result: await handler.handle(input, options) }),
        ...(claim ? { handleClaim: claim } : {}) };
}

/** A failed result carries its reason in `error`; the span saves that code and message with the job kind. */
export function timedJob({ name, handler }: { name: string; handler: ReasonedJobHandler },
    optional: { job?: Timing['job']; claimOf?: ReturnType<typeof noteClaims>['claimOf'] } = {}): Pick<JobHandler, 'handle' | 'handleClaim'> {
    const { job, claimOf } = optional;
    if (!job) return untimed({ handler });
    const claim = handler.handleClaim;
    const seen = ({ operationId }: { operationId: string }) => ({ claim: claimOf?.({ operationId }) });
    const settledBadly = ({ operationId }: { operationId: string }) => {
        const settled = claimOf?.({ operationId })?.settled;
        return settled !== undefined && failedStates.has(settled);
    };
    return {
        handle: async (input, options) => transportResult({ result: await job({ kind: name, run: async () => handler.handle(input, options),
            failed: ({ result }) => result.kind === 'failure' }, seen(input.job)) }),
        ...(claim ? { handleClaim: (input: ClaimedJob, options?: RunOptions) =>
            job({ kind: name, run: async () => claim(input, options),
                failed: ({ result }) => !result.ok || !!result.error || settledBadly(input.job) }, seen(input.job)) } : {}),
    };
}

type RoutineResult = { status: string; errorCode?: string | null | undefined; error?: string | null | undefined };

/** The scheduler names its codes in capitals; the job record keeps lower-case ones. */
function routineRun<T extends RoutineResult>({ result }: { result: T }): { result: T; error?: JobReason } {
    if (result.status !== 'failed') return { result };
    const code = String(result.errorCode ?? '').toLowerCase();
    return { result, error: { code: /^[a-z_]{1,40}$/.test(code) ? code : 'unavailable',
        message: result.error || 'The scheduled run failed and gave no reason.' } };
}

/** Scheduler runs end when their completion settles, so the span covers the whole run. */
export function timedRoutine({ handler }: { handler: RoutineHandler }, optional: { job?: Timing['job'] } = {}): RoutineHandler {
    const { job } = optional;
    if (!job) return handler;
    return Object.assign(Object.create(handler) as RoutineHandler, {
        start(context: Parameters<RoutineHandler['start']>[0]) {
            const started = handler.start(context);
            const completion = job({ kind: handler.kind, run: async () => routineRun({ result: await started.completion }),
                failed: ({ result }) => result.result.status === 'failed' });
            return { ...started, completion: completion.then(done => done.result) };
        },
    });
}
