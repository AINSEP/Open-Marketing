/** One `job.run` span around each background handler, labelled with its fixed job kind. */
import type { JobHandler } from '@open-marketing/jobs';
import type { SchedulerPlugin } from '../composition/scheduler.js';
import type { Timing } from './timing.js';

/** Named through the plugin port, so only the scheduler's own files import its service package. */
type RoutineHandler = ReturnType<SchedulerPlugin['createReminderHandler']>;

export function timedJob({ name, handler }: { name: string; handler: Pick<JobHandler, 'handle' | 'handleClaim'> },
    optional: { job?: Timing['job'] } = {}): Pick<JobHandler, 'handle' | 'handleClaim'> {
    const { job } = optional;
    if (!job) return handler;
    const claim = handler.handleClaim;
    return {
        handle: (input, options) => job({ kind: name, run: async () => handler.handle(input, options), failed: ({ result }) => result.kind === 'failure' }),
        ...(claim ? { handleClaim: (input: Parameters<typeof claim>[0], options?: Parameters<typeof claim>[1]) =>
            job({ kind: name, run: async () => claim(input, options), failed: ({ result }) => !result.ok }) } : {}),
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
