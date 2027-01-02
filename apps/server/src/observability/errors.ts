/** Error rows in the local trace log. The thrown error is passed on whole: the local store and an outside
 * export each mask its text with the same function before keeping it (see error-text.ts). */
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { exportSafeName } from '@jini-ai/core/redaction';
import type { CaptureEvent } from '@open-marketing/contracts';
import { z } from 'zod';

type Attributes = Record<string, string | number>;
type Kept = { label?: string; attributes?: Attributes; origin?: 'page' };
const classPattern = /^[A-Za-z]{0,48}(?:Error|Exception)$/;
/** Any fixed code: OM's own words, a driver's `SQLITE_BUSY`, a service's `E-1042`. Never a sentence. */
export const errorCode = /^[A-Za-z0-9_.-]{1,64}$/;
const failure = z.object({ error: z.object({ code: z.string().regex(errorCode).optional().catch(undefined), message: z.string().optional().catch(undefined) }) });

/** The code and message of a failure reply, whatever else the reply holds or gets wrong. */
export function failureOf({ reply }: { reply: unknown }): { code?: string; message?: string } {
    const { code, message } = failure.safeParse(reply).data?.error ?? {};
    return { ...(code === undefined ? {} : { code }), ...(message === undefined ? {} : { message }) };
}

export function errorClass({ error }: { error: unknown }, { exactSecrets }: { exactSecrets?: readonly string[] } = {}): string {
    const name = error instanceof Error ? error.name : '';
    return (classPattern.test(name) ? exportSafeName(name, { exactSecrets }) : undefined) ?? 'Error';
}

/** An error made from known words, for a failure that was never thrown. Keep the reporting location for returned failures. */
export function namedError({ name }: { name: string }, { message = name }: { message?: string } = {}): Error {
    const error = new Error(message);
    error.name = name;
    if (name !== 'HttpError' && name !== 'JobError') delete error.stack;
    return error;
}

export function keepError(required: { port: ObservabilityPort; operation: string; error: unknown }, optional: Kept = {}): Promise<boolean> {
    try {
        const kept = required.port.reportError({ error: required.error,
            context: { operation: required.operation, level: 'error', ...optional } });
        return Promise.resolve(kept).then(value => value !== false).catch(() => { /* A failed error report must not replace the original failure. */ return false; });
    } catch { /* Keeping an error must not raise another. */ return Promise.resolve(false); }
}

/** A typed failure reply or job result, with its code and message. A cancelled one is not an error. */
export function keepFailure(required: { port: ObservabilityPort; operation: string; errorName: string; result: unknown }, optional: Kept = {}): void {
    const { code, message } = failureOf({ reply: required.result });
    if (code === 'cancelled') return;
    const error = namedError({ name: required.errorName }, message ? { message } : {});
    keepError({ ...required, error: code ? Object.assign(error, { code }) : error }, optional);
}

export type Settled<T> = { threw: false; value: T } | { threw: true; error: unknown };

/** Records what a run throws and hands it back instead of raising it. The tracked span around the call
 * would otherwise keep a second row; the caller raises it again, unchanged, outside that span. */
export async function keepThrown<T>(required: { port: ObservabilityPort; operation: string; run: () => Promise<T> }, optional: Kept = {}): Promise<Settled<T>> {
    try { return { threw: false, value: await required.run() }; }
    catch (error) {
        keepError({ port: required.port, operation: required.operation, error }, optional);
        return { threw: true, error };
    }
}

export function raiseThrown<T>({ settled }: { settled: Settled<T> }): T {
    if (settled.threw) throw settled.error;
    return settled.value;
}

/** The two page errors the browser sends: a class name, one code position and, when sent, what the error said. */
export function keepPageError({ port, local, event }: { port: ObservabilityPort; local?: ObservabilityPort; event: CaptureEvent }): Promise<boolean> | undefined {
    if (event.name !== 'studio.render_crash' && event.name !== 'studio.uncaught_error') return;
    const name = event.errorName ?? 'Error';
    const detail = event.errorMessage ?? (event.location ? `${name} at ${event.location}` : name);
    const message = `${event.screen}: ${detail}`;
    // `page` is how the reads tell a browser error from a server one. The class and code keep different
    // errors apart; a screen given as the label would replace the class, so it is only an attribute.
    const failure = { operation: event.name, error: Object.assign(namedError({ name }, { message }), { code: event.errorCode }) };
    const context: Kept = { origin: 'page',
        attributes: { 'om.code': event.errorCode, ...(event.screen ? { 'om.screen': event.screen } : {}),
            ...(event.location ? { 'om.location': event.location } : {}) } };
    const saved = keepError({ port: local ?? port, ...failure }, context);
    if (local && port !== local) void keepError({ port, ...failure }, context);
    return saved;
}
