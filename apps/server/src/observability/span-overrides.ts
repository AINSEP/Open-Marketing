/** The local store mints its own ids and reads its own clock. These two options of its factory let OM
 * record a span under an incoming trace id, or one that has already finished, with its real times.
 * Every value is consumed by the synchronous port call that follows setting it. */
import { randomBytes } from 'node:crypto';

export function createSpanOverrides(optional: { now?: () => number } = {}) {
    let next: { traceId?: string; spanId?: string; times: number[] } = { times: [] };
    const take = ({ key }: { key: 'traceId' | 'spanId' }): string | undefined => {
        const value = next[key];
        next[key] = undefined;
        return value;
    };
    return {
        factoryOptions: {
            now: (): number => next.times.shift() ?? (optional.now ?? Date.now)(),
            mintId: ({ bytes }: { bytes: number }): string => take({ key: bytes === 16 ? 'traceId' : 'spanId' }) ?? randomBytes(bytes).toString('hex'),
        },
        /** `times` are read in order: start, then end. Whatever the call leaves is dropped, and the values
         * of an enclosing call, used or not, are as they were. */
        with<T>({ work }: { work: () => T }, given: { traceId?: string; spanId?: string; times?: readonly number[] } = {}): T {
            const enclosing = next;
            next = { traceId: given.traceId, spanId: given.spanId, times: [...given.times ?? []] };
            try { return work(); }
            finally { next = enclosing; }
        },
    };
}
export type SpanOverrides = ReturnType<typeof createSpanOverrides>;
