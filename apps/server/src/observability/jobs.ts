/** One `job.run` span around each background handler, labelled with its fixed job kind. */
import type { ClockPort } from '@open-marketing/contracts';
import type { Completion, JobDispatchPort, JobHandler, JobRepoPort } from '@open-marketing/jobs';
import type { SchedulerPlugin } from '../composition/scheduler.js';
import type { JobClaim, Timing } from './timing.js';

/** Named through the plugin port, so only the scheduler's own files import its service package. */
type RoutineHandler = ReturnType<SchedulerPlugin['createReminderHandler']>;

/** A handler that settles its own claim answers "stored", even when what it stored is a failure. */
const failedStates: ReadonlySet<Completion['state']> = new Set(['failed', 'denied', 'reconcile', 'retry']);

/** Only the claim knows how long a job was due before a worker took it, and which try this is.
 * The worker runs one job at a time, so the latest claim is the one being handled. */
export function noteClaims({ dispatcher, clock }: { dispatcher: JobDispatchPort; clock: ClockPort }) {
    let latest: (JobClaim & { operationId: string; jobId: string; settled?: Completion['state']; reason?: unknown }) | undefined;
    const noted: JobDispatchPort = { ...dispatcher,
        async dispatchClaim(claim, options) {
            latest = { operationId: claim.job.operationId, jobId: claim.lease.id, attempt: claim.lease.attempts,
                waitMs: Math.max(0, clock.now({}) - claim.lease.availableAt) };
            return await dispatcher.dispatchClaim?.(claim, options) ?? { ok: true, value: null };
        } };
    const claimOf = ({ operationId }: { operationId: string }) => latest?.operationId === operationId ? latest : undefined;
    return { dispatcher: noted, claimOf,
        /** A handler that settles its own claim returns no failure, so it notes the failed result here. */
        noteReason({ jobId, reason }: { jobId: string; reason: unknown }): void {
            if (latest?.jobId === jobId) latest.reason = reason;
        },
        /** The same outbox, noting how the claim being handled was settled. */
        noteOutbox: ({ outbox }: { outbox: JobRepoPort['outbox'] }): JobRepoPort['outbox'] => ({ ...outbox,
            async complete(fence, completion) {
                const applied = await outbox.complete(fence, completion);
                if (applied && latest?.jobId === fence.id) latest.settled = completion.state;
                return applied;
            } }) };
}

export function timedJob({ name, handler }: { name: string; handler: Pick<JobHandler, 'handle' | 'handleClaim'> },
    optional: { job?: Timing['job']; claimOf?: ReturnType<typeof noteClaims>['claimOf'] } = {}): Pick<JobHandler, 'handle' | 'handleClaim'> {
    const { job, claimOf } = optional;
    if (!job) return handler;
    const claim = handler.handleClaim;
    const seen = ({ operationId }: { operationId: string }) => ({ claim: claimOf?.({ operationId }) });
    const settledBadly = ({ operationId }: { operationId: string }) => {
        const settled = claimOf?.({ operationId })?.settled;
        return settled !== undefined && failedStates.has(settled);
    };
    return {
        handle: (input, options) => job({ kind: name, run: async () => handler.handle(input, options), failed: ({ result }) => result.kind === 'failure' },
            seen(input.job)),
        ...(claim ? { handleClaim: (input: Parameters<typeof claim>[0], options?: Parameters<typeof claim>[1]) =>
            job({ kind: name, run: async () => claim(input, options), failed: ({ result }) => !result.ok || settledBadly(input.job),
                reason: () => claimOf?.(input.job)?.reason }, seen(input.job)) } : {}),
    };
}

/** Scheduler runs end when their completion settles, so the span covers the whole run. */
export function timedRoutine({ handler }: { handler: RoutineHandler }, optional: { job?: Timing['job'] } = {}): RoutineHandler {
    const { job } = optional;
    if (!job) return handler;
    return Object.assign(Object.create(handler) as RoutineHandler, {
        start(context: Parameters<RoutineHandler['start']>[0]) {
            const started = handler.start(context);
            return { ...started, completion: job({ kind: handler.kind, run: () => started.completion, failed: ({ result }) => result.status === 'failed' }) };
        },
    });
}
