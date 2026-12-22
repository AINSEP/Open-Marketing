/** Times each statement of the app database at its one native handle. */
import type Database from 'better-sqlite3';

type Statement = { operation: string; table?: string };
/** `describe` reads the statement's keywords, and is called only for a query worth naming. */
type Sink = (required: { durationMs: number; failed: boolean; describe: () => Statement }) => void;
const operations = /^\s*(?:--[^\n]*\n\s*)*(select|insert|update|delete|replace|with|begin|commit|rollback|savepoint|release|pragma|create|alter|drop)\b/i;
const tables = /\b(?:from|into|update|table(?:\s+if\s+(?:not\s+)?exists)?)\s+"?([A-Za-z_][A-Za-z0-9_]{0,63})\b/i;

/** Keywords only: no statement text and no values leave this function. */
export function describeStatement(sql: string): { operation: string; table?: string } {
    const operation = operations.exec(sql)?.[1]?.toLowerCase() ?? 'other';
    const table = tables.exec(sql)?.[1]?.toLowerCase();
    return table ? { operation, table } : { operation };
}

/** A fast query costs two clock reads here and two adds in the sink: no text is read or built. */
function timed({ call, describe, sink }: { call: (...args: unknown[]) => unknown; describe: () => Statement; sink: Sink }) {
    return (...args: unknown[]): unknown => {
        const started = performance.now();
        let failed = true;
        try {
            const result = call(...args);
            failed = false;
            return result;
        } finally { sink({ durationMs: performance.now() - started, failed, describe }); }
    };
}

/** Call once, before anything prepares statements on this handle. */
export function timeDatabase({ native, sink }: { native: Database.Database; sink: Sink }): void {
    const prepare = native.prepare.bind(native) as (sql: string) => object;
    Object.assign(native, { prepare(sql: string) {
        const statement = prepare(sql);
        const describe = (): Statement => describeStatement(sql);
        for (const method of ['run', 'get', 'all'] as const) {
            const call = Reflect.get(statement, method) as (...args: unknown[]) => unknown;
            Reflect.set(statement, method, timed({ call: call.bind(statement), describe, sink }));
        }
        return statement;
    } });
}
