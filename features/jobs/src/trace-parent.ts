/**
 * @file Which trace a queued job continues. The host scopes a reader around work that may enqueue;
 * the SQL outbox stores the value beside the job's context, so the worker can put its run under the
 * request that asked for it. Diagnostics only: never part of the job's context, digest or authority.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** W3C version-00 `traceparent` with nonzero ids. */
export const traceparentPattern = /^00-(?!0{32})[0-9a-f]{32}-(?!0{16})[0-9a-f]{16}-[0-9a-f]{2}$/;
const reader = new AsyncLocalStorage<() => string | undefined>();

/** Runs `work` so that every job it queues remembers what `read` answers at that moment.
 * @example withEnqueueTraceparent({ read: activeTraceparent, work: handleRequest }) */
export function withEnqueueTraceparent<T>(required: { read(): string | undefined; work(): T }, _optional: Record<string, never> = {}): T {
    return reader.run(() => required.read(), () => required.work());
}

/** The trace parent to store with a job queued now. A missing, broken or failing reader means none. */
export function enqueueTraceparent(_required: Record<string, never>, _optional: Record<string, never> = {}): string | undefined {
    try {
        const value = reader.getStore()?.();
        return value !== undefined && traceparentPattern.test(value) ? value : undefined;
    } catch { /* Missing trace context must not prevent a job from running. */ return undefined; }
}
