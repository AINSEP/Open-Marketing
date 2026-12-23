/** One `job.run` span around each background handler, labelled with its fixed job kind. */
import type { ClockPort } from '@open-marketing/contracts';
import type { JobDispatchPort, JobHandler } from '@open-marketing/jobs';
import type { SchedulerPlugin } from '../composition/scheduler.js';
import type { JobClaim, Timing } from './timing.js';

/** Named through the plugin port, so only the scheduler's own files import its service package. */
type RoutineHandler = ReturnType<SchedulerPlugin['createReminderHandler']>;

/** Only the claim knows how long a job was due before a worker took it, and which try this is.
 * The worker runs one job at a time, so the latest claim is the one being handled. */
export function noteClaims({ dispatcher, clock }: { dispatcher: JobDispatchPort; clock: ClockPort }) {
    let latest: (JobClaim & { operationId: string }) | undefined;
    const noted: JobDispatchPort = { ...dispatcher,
        async dispatchClaim(claim, options) {
            latest = { operationId: claim.job.operationId, attempt: claim.lease.attempts,
                waitMs: Math.max(0, clock.now({}) - claim.lease.availableAt) };
            return await dispatcher.dispatchClaim?.(claim, options) ?? { ok: true, value: null };
        } };
    return { dispatcher: noted,
        claimOf: ({ operationId }: { operationId: string }): JobClaim | undefined => latest?.operationId === operationId ? latest : undefined };
}

export function timedJob({ name, handler }: { name: string; handler: Pick<JobHandler, 'handle' | 'handleClaim'> },
    optional: { job?: Timing['job']; claimOf?: ReturnType<typeof noteClaims>['claimOf'] } = {}): Pick<JobHandler, 'handle' | 'handleClaim'> {
    const { job, claimOf } = optional;
    if (!job) return handler;
    const claim = handler.handleClaim;
    const seen = ({ operationId }: { operationId: string }) => ({ claim: claimOf?.({ operationId }) });
    return {
        handle: (input, options) => job({ kind: name, run: async () => handler.handle(input, options), failed: ({ result }) => result.kind === 'failure' },
            seen(input.job)),
        ...(claim ? { handleClaim: (input: Parameters<typeof claim>[0], options?: Parameters<typeof claim>[1]) =>
            job({ kind: name, run: async () => claim(input, options), failed: ({ result }) => !result.ok }, seen(input.job)) } : {}),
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
