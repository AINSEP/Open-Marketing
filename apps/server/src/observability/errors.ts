/** Error rows in the local trace log. Only fixed words, class names and code positions are passed on, never
 * a message or stack text: the same report also goes to an outside export when one is on. */
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { CaptureEvent } from '@open-marketing/contracts';
import { z } from 'zod';

type Attributes = Record<string, string | number>;
type Kept = { label?: string; attributes?: Attributes };
const classPattern = /^[A-Za-z]{0,48}(?:Error|Exception)$/;
const coded = z.object({ error: z.object({ code: z.string().regex(/^[a-z_]{1,40}$/) }) });

export function errorClass({ error }: { error: unknown }): string {
    const name = error instanceof Error ? error.name : '';
    return classPattern.test(name) ? name : 'Error';
}

export function keepError(required: { port: ObservabilityPort; operation: string; errorName: string }, optional: Kept = {}): void {
    const error = new Error(required.errorName);
    error.name = required.errorName;
    delete error.stack;
    try {
        const kept = required.port.reportError({ error, context: { operation: required.operation, level: 'error', ...optional } });
        void Promise.resolve(kept).catch(() => undefined);
    } catch { /* Keeping an error must not raise another. */ }
}

/** A typed failure reply or job result, with its fixed code. A cancelled one is not an error. */
export function keepFailure(required: { port: ObservabilityPort; operation: string; errorName: string; result: unknown }, optional: Kept = {}): void {
    const parsed = coded.safeParse(required.result);
    const code = parsed.success ? parsed.data.error.code : undefined;
    if (code === 'cancelled') return;
    keepError(required, { ...optional, attributes: { ...optional.attributes, ...(code ? { 'om.code': code } : {}) } });
}

/** Records what a run throws, then lets it reach the caller unchanged. */
export async function keepThrown<T>(required: { port: ObservabilityPort; operation: string; run: () => Promise<T> }, optional: Kept = {}): Promise<T> {
    try { return await required.run(); }
    catch (error) {
        keepError({ port: required.port, operation: required.operation, errorName: errorClass({ error }) }, optional);
        throw error;
    }
}

/** The two page errors the browser sends, already reduced there to a class name and one code position. */
export function keepPageError({ port, event }: { port: ObservabilityPort; event: CaptureEvent }): void {
    if (event.name !== 'studio.render_crash' && event.name !== 'studio.uncaught_error') return;
    keepError({ port, operation: event.name, errorName: event.errorName ?? 'Error' }, { label: event.screen,
        attributes: { 'om.code': event.errorCode, ...(event.location ? { 'om.location': event.location } : {}) } });
}
