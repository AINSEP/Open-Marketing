import type { Outcome } from '@open-marketing/contracts';

const unsentRefusals = new WeakSet<object>();

/** Mark a tool's refusal as made before anything left the host, so the dispatcher reports it as failed with its
 * reason. Leave a failure unmarked when the action may have been sent: it is then reported as unknown.
 * @example return sending ? result : unsentRefusal({ result });
 */
export function unsentRefusal<T>({ result }: { result: Outcome<T> }): Outcome<T> {
    if (result.ok) return result;
    // Refusals can be shared constants, so only this copy carries the mark.
    const refusal = { ...result };
    unsentRefusals.add(refusal);
    return refusal;
}

export function isUnsentRefusal({ result }: { result: Outcome<unknown> }): boolean {
    return unsentRefusals.has(result);
}
