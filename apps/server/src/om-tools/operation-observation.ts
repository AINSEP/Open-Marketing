import type { AppError, ObserverPort } from '@open-marketing/contracts';
import type { StoredToolOperation } from '../om-tool-types.js';

/** Diagnostics keep trace identity and error classification while redacting the entire source message. */
export function observeOperationFailure({ observer, operation, name, failure }: {
    observer: ObserverPort;
    operation: StoredToolOperation;
    name: 'om.tools.invoke' | 'om.tools.operation.save';
    failure: { code: AppError['code'] } | { thrown: unknown };
}): void {
    try {
        const { correlationId, traceId, runId } = operation.context;
        const details = 'code' in failure
            ? { outcome: failure.code, errorClass: 'AppError' }
            : { outcome: 'unavailable', errorClass: thrownErrorClass({ error: failure.thrown }) };
        const event = { operation: name, correlationId, traceId, runId, operationId: operation.call.operationId,
            ...details, message: '[redacted]' };
        observer.observe(event);
    } catch { /* Observation cannot alter operation settlement or persistence. */ }
}

function thrownErrorClass({ error }: { error: unknown }): string {
    if (!(error instanceof Error)) return typeof error;
    const name: unknown = Object.getPrototypeOf(error)?.constructor?.name;
    return typeof name === 'string' && /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(name) ? name : 'Error';
}
