/** Error rows in the local trace log. The thrown error is passed on whole: the local store and an outside
 * export each mask its text with the same function before keeping it (see error-text.ts). */
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { exportSafeName } from '@jini-ai/core/redaction';
import type { CaptureEvent } from '@open-marketing/contracts';
import { z } from 'zod';

type Attributes = Record<string, string | number>;
type Kept = { label?: string; attributes?: Attributes; origin?: 'page' };
const classPattern = /^[A-Za-z]{0,48}(?:Error|Exception)$/;
const failure = z.object({ error: z.object({ code: z.string().regex(/^[a-z_]{1,40}$/), message: z.string().optional().catch(undefined) }) });

export function errorClass({ error }: { error: unknown }, { exactSecrets }: { exactSecrets?: readonly string[] } = {}): string {
    const name = error instanceof Error ? error.name : '';
    return (classPattern.test(name) ? exportSafeName(name, { exactSecrets }) : undefined) ?? 'Error';
}

/** An error made from known words, for a failure that was never thrown. It has no stack. */
function namedError({ name }: { name: string }, { message = name }: { message?: string } = {}): Error {
    const error = new Error(message);
    error.name = name;
    delete error.stack;
    return error;
}

export function keepError(required: { port: ObservabilityPort; operation: string; error: unknown }, optional: Kept = {}): void {
    try {
        const kept = required.port.reportError({ error: required.error,
            context: { operation: required.operation, level: 'error', ...optional } });
        void Promise.resolve(kept).catch(() => { /* A failed error report must not replace the original failure. */ return undefined; });
    } catch { /* Keeping an error must not raise another. */ }
}

/** A typed failure reply or job result, with its code and message. A cancelled one is not an error. */
export function keepFailure(required: { port: ObservabilityPort; operation: string; errorName: string; result: unknown }, optional: Kept = {}): void {
    const parsed = failure.safeParse(required.result);
    const found = parsed.success ? parsed.data.error : undefined;
    if (found?.code === 'cancelled') return;
    const error = namedError({ name: required.errorName }, found?.message ? { message: found.message } : {});
    keepError({ ...required, error: found ? Object.assign(error, { code: found.code }) : error }, optional);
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

/** A failed hold-to-talk: the fixed failure kind only, so no audio or transcript can reach a record. */
function keepVoiceFailure({ port, event }: { port: ObservabilityPort; event: Extract<CaptureEvent, { name: 'studio.voice_failed' }> }): void {
    const error = Object.assign(namedError({ name: 'VoiceInputError' }, { message: event.errorCode }), { code: event.errorCode });
    keepError({ port, operation: event.name, error }, { origin: 'page', attributes: { 'om.code': event.errorCode } });
}

/** The two page errors the browser sends: a class name, one code position and, when sent, what the error said. */
export function keepPageError({ port, event }: { port: ObservabilityPort; event: CaptureEvent }): void {
    if (event.name === 'studio.voice_failed') return keepVoiceFailure({ port, event });
    if (event.name !== 'studio.render_crash' && event.name !== 'studio.uncaught_error') return;
    const name = event.errorName ?? 'Error';
    const detail = event.errorMessage ?? (event.location ? `${name} at ${event.location}` : name);
    const message = `${event.screen}: ${detail}`;
    // `page` is how the reads tell a browser error from a server one. The class and code keep different
    // errors apart; a screen given as the label would replace the class, so it is only an attribute.
    keepError({ port, operation: event.name, error: Object.assign(namedError({ name }, { message }), { code: event.errorCode }) }, { origin: 'page',
        attributes: { 'om.code': event.errorCode, ...(event.screen ? { 'om.screen': event.screen } : {}),
            ...(event.location ? { 'om.location': event.location } : {}) } });
}
