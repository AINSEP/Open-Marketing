import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { errorClass, keepError } from './errors.js';

type Failure = Parameters<ErrorReporter['record']>[0];
export type Reporter = { record(input: Failure, options?: Parameters<ErrorReporter['record']>[1]): void };

export function report({ reporter, runId, ...input }: Failure & { reporter?: Reporter; runId?: string }): void {
    try {
        if (runId) reporter?.record(input, { attributes: { 'om.run_id': runId } });
        else reporter?.record(input);
    }
    catch { /* Evidence cannot change the caller's result. */ }
}

// Identifiers from static application queries only. Never trust SQL supplied to prepare.
const identifiers = new Set(['om_owner_settings', 'value_json', 'key', 'owner_id', 'workspace_id']);
const diagnosis = /^(no such column|no such table|UNIQUE constraint failed|NOT NULL constraint failed|CHECK constraint failed): (\w+(?:\.\w+)?(?:, \w+(?:\.\w+)?)*)$/;

function databaseMessage({ error }: { error: unknown }): string {
    const match = error instanceof Error && diagnosis.exec(error.message);
    if (match && match[2]?.split(/\.|, /).every(name => identifiers.has(name))) return match[0];
    return 'message withheld';
}

export function evidence({ port }: { port: ObservabilityPort }): Reporter {
    return { record({ error, operation, step }, options) {
        const runId = options?.attributes?.['om.run_id'];
        const message = operation.startsWith('db.') ? databaseMessage({ error }) : 'message withheld';
        const safe = new Error(step + ': ' + message);
        delete safe.stack;
        safe.name = errorClass({ error });
        const code = error instanceof Error && 'code' in error ? error.code : undefined;
        if (typeof code === 'string' && /^SQLITE_[A-Z_]{1,40}$/.test(code)) Object.assign(safe, { code });
        keepError({ port, operation, error: safe }, { attributes: { 'om.step': step, ...(typeof runId === 'string' ? { 'om.run_id': runId } : {}) } });
    } };
}
