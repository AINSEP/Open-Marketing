import { toolFailureDetailSchema, type AppError, type ObserverPort } from '@open-marketing/contracts';
import type { StoredToolOperation } from '../om-tool-types.js';

/** Diagnostics keep trace identity and error classification while redacting the entire source message. */
export function observeOperationFailure({ observer, operation, name, failure }: {
    observer: ObserverPort;
    operation: Pick<StoredToolOperation, 'context' | 'call'>;
    name: 'om.tools.invoke' | 'om.tools.operation.save' | 'om.tools.refused';
    failure: { code: AppError['code']; message?: string } | { thrown: unknown };
}): void {
    try {
        const { correlationId, traceId, runId } = operation.context;
        const details = 'code' in failure
            ? { outcome: failure.code, errorClass: 'AppError' }
            : { outcome: 'unavailable', errorClass: thrownErrorClass({ error: failure.thrown }) };
        const event = { operation: name, correlationId, traceId, runId, operationId: operation.call.operationId,
            toolName: operation.call.name, ...details,
            message: toolFailureDetailSchema.safeParse('message' in failure ? failure.message : undefined).data ?? '[redacted]' };
        observer.observe(event);
    } catch { /* Observation cannot alter operation settlement or persistence. */ }
}

function thrownErrorClass({ error }: { error: unknown }): string {
    if (!(error instanceof Error)) return typeof error;
    const name: unknown = Object.getPrototypeOf(error)?.constructor?.name;
    return typeof name === 'string' && /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(name) ? name : 'Error';
}
