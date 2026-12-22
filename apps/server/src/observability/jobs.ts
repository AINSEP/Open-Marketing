/** One `job.run` span around each background handler, labelled with its fixed job kind. */
import type { RoutineJobHandler } from '@jini-ai/daemon';
import type { JobHandler } from '@open-marketing/jobs';
import type { Timing } from './timing.js';

export function timedJob({ name, handler }: { name: string; handler: Pick<JobHandler, 'handle' | 'handleClaim'> },
    optional: { job?: Timing['job'] } = {}): Pick<JobHandler, 'handle' | 'handleClaim'> {
    const { job } = optional;
    if (!job) return handler;
    const claim = handler.handleClaim;
    return {
        handle: (...args) => job({ kind: name, run: async () => handler.handle(...args), failed: result => result.kind === 'failure' }),
        ...(claim ? { handleClaim: (...args: Parameters<typeof claim>) => job({ kind: name, run: async () => claim(...args), failed: result => !result.ok }) } : {}),
    };
}

/** Scheduler runs end when their completion settles, so the span covers the whole run. */
export function timedRoutine<Input>({ handler }: { handler: RoutineJobHandler<Input> }, optional: { job?: Timing['job'] } = {}): RoutineJobHandler<Input> {
    const { job } = optional;
    if (!job) return handler;
    return Object.assign(Object.create(handler) as RoutineJobHandler<Input>, {
        start(context: Parameters<RoutineJobHandler<Input>['start']>[0]) {
            const started = handler.start(context);
            return { ...started, completion: job({ kind: handler.kind, run: () => started.completion, failed: result => result.status === 'failed' }) };
        },
    });
}
