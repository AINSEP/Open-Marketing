import { z } from 'zod';
import { idSchema, toolFailureDetailSchema, unsentRequestDetail } from '@open-marketing/contracts';
import type { AppError, CallContext, Outcome } from '@open-marketing/contracts';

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

/** Only public card instructions belong in the model reply. Keep them within the transcript's single-line bound. */
export function cardRefusal({ message, code = 'unavailable' }: { message: string; code?: AppError['code'] }): Outcome<never> {
    const detail = (unsentRequestDetail + ' ' + message).replace(/\s+/g, ' ').trim().slice(0, 1000);
    return unsentRefusal({ result: { ok: false, error: { code, message: detail, retryable: false } } });
}

export function isUnsentRefusal({ result }: { result: Outcome<unknown> }): boolean {
    return unsentRefusals.has(result);
}

/** The operation a call names, before the call is validated. */
export function claimedOperation({ input }: { input: unknown }): string | undefined {
    const named = z.looseObject({ operationId: idSchema }).safeParse(input);
    return named.success ? named.data.operationId : undefined;
}

type JobHistory = (input: { context: CallContext; operationId: string }) => Promise<Outcome<unknown>>;

/** True when no job exists for this operation. Only "no such job in this scope" proves there was no earlier dispatch.
 * @example if (!await neverDispatched({ history: jobs.history }, { context, operationId })) return unknown;
 * @complexity One scoped job lookup.
 */
export async function neverDispatched({ history }: { history: JobHistory }, { context, operationId }: { context: CallContext; operationId?: string }): Promise<boolean> {
    if (!operationId) return true;
    const job = await history({ context, operationId });
    return !job.ok && job.error.code === 'forbidden';
}

/** A write stopped before any job exists for its operation: reported as failed with the reason, so it can be
 * fixed and sent again. A timeout or cancelled call stays unmarked, as does an operation that already has a
 * job (it may have reached the platform, whatever a repeat call finds).
 * @example return refusedBeforeJob({ result, history: jobs.history }, { context, operationId });
 * @complexity One scoped job lookup.
 */
export async function refusedBeforeJob({ result, history }: { result: Outcome<never>; history: JobHistory },
    { context, operationId }: { context: CallContext; operationId?: string }): Promise<Outcome<never>> {
    if (result.ok) return result;
    const { error } = result;
    if (!isUnsentRefusal({ result }) && (error.code === 'unavailable' || error.code === 'cancelled')) return result;
    // An earlier attempt may have reached the platform, so a mark on this refusal must not survive.
    if (!await neverDispatched({ history }, { context, operationId })) return isUnsentRefusal({ result }) ? { ...result } : result;
    // A message already written for the person is kept as it is.
    const message = toolFailureDetailSchema.safeParse(error.message).success ? error.message
        : `${unsentRequestDetail} ${error.message}`.replace(/\s+/g, ' ').trim().slice(0, 1000);
    return unsentRefusal({ result: { ok: false, error: { ...error, message } } });
}
