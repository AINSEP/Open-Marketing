import { report as diagnose, type Reporter } from './evidence.js';
/** Times each statement of the app database at its one native handle. */
import type { SqliteClient, SqliteSyncStatement } from '@jini-ai/core/contracts/storage';
import type Database from 'better-sqlite3';

type Statement = { operation: string; table?: string };
/** `describe` reads the statement's keywords, and is called only for a query worth naming. */
type Sink = (required: { durationMs: number; failed: boolean; describe: () => Statement }) => void;
const operations = /^\s*(?:--[^\n]*\n\s*)*(select|insert|update|delete|replace|with|begin|commit|rollback|savepoint|release|pragma|create|alter|drop)\b/i;
const tables = /\b(?:from|into|update|table(?:\s+if\s+(?:not\s+)?exists)?)\s+"?([A-Za-z_][A-Za-z0-9_]{0,63})\b/i;

/** Keywords only: no statement text and no values leave this function. */
export function describeStatement({ sql }: { sql: string }): { operation: string; table?: string } {
    const operation = operations.exec(sql)?.[1]?.toLowerCase() ?? 'other';
    const table = tables.exec(sql)?.[1]?.toLowerCase();
    return table ? { operation, table } : { operation };
}

type Watch = { reporter?: Reporter; describe: () => Statement; sink: Sink };

function report({ started, failed, sink, describe }: Watch & { started: number; failed: boolean }): void {
    try { sink({ durationMs: performance.now() - started, failed, describe }); }
    catch { /* Preserve the database result or exception. */ }
}

/** A fast query costs two clock reads here and two adds in the sink: no text is read or built. */
function measure<Result>({ work, reporter, step, describe, sink }: Watch & { step: string; work: () => Result }): Result {
    const started = performance.now();
    let failed = true;
    try {
        const result = work();
        failed = false;
        return result;
    } catch (error) {
        diagnose({ reporter, error, operation: 'db.query', step });
        throw error;
    } finally { report({ started, failed, sink, describe }); }
}

type Rows = Iterator<unknown>;

/** Rows are read one at a time, and only the reads count: what the caller does between them is not the query.
 * Reported once, when the rows run out, a read fails or the caller stops early. */
function timedRows({ open, ...watch }: Watch & { open: () => Rows }): IterableIterator<unknown> {
    let durationMs = 0;
    let reported = false;
    const finish = ({ failed }: { failed: boolean }): void => {
        if (reported) return;
        reported = true;
        report({ ...watch, started: performance.now() - durationMs, failed });
    };
    const timed = <Result>({ work }: { work(): Result }): Result => {
        const started = performance.now();
        try {
            const result = work();
            durationMs += performance.now() - started;
            return result;
        } catch (error) {
            durationMs += performance.now() - started;
            diagnose({ reporter: watch.reporter, error, operation: 'db.query', step: 'iterate' });
            finish({ failed: true });
            throw error;
        }
    };
    // Opened at once, as the driver does, so a wrong value is refused here and not at the first row.
    const rows = timed({ work: open });
    return {
        [Symbol.iterator]() { return this; },
        next() {
            const row = timed({ work: () => rows.next() });
            if (row.done) finish({ failed: false });
            return row;
        },
        return(value?: unknown) {
            const row = rows.return?.(value) ?? { done: true as const, value };
            finish({ failed: false });
            return row;
        },
    };
}

function timeStatement({ statement, ...watch }: Watch & { statement: SqliteSyncStatement }): void {
    const run = statement.run.bind(statement);
    const get = statement.get.bind(statement);
    const all = statement.all.bind(statement);
    const iterate = (statement as unknown as Database.Statement).iterate?.bind(statement);
    statement.run = (...values) => measure({ ...watch, step: 'run', work: () => run(...values) });
    statement.get = (...values) => measure({ ...watch, step: 'get', work: () => get(...values) });
    statement.all = (...values) => measure({ ...watch, step: 'all', work: () => all(...values) });
    if (iterate) (statement as unknown as Database.Statement).iterate = (...values) => timedRows({ ...watch, open: () => iterate(...values) });
}

/** Call once, before anything prepares statements on this handle. */
export function timeDatabase({ native, sink, reporter }: { reporter?: Reporter; native: Database.Database; sink: Sink }): void {
    const client = native as unknown as SqliteClient;
    const prepare = client.prepare.bind(client);
    const exec = native.exec.bind(native);
    native.exec = source => measure({ reporter, sink, step: 'exec', describe: () => describeStatement({ sql: source }), work: () => exec(source) });
    client.prepare = source => {
        let statement: SqliteSyncStatement;
        const started = performance.now();
        try { statement = prepare(source) as SqliteSyncStatement; }
        catch (error) {
            diagnose({ reporter, error, operation: 'db.query', step: 'prepare' });
            report({ started, failed: true, sink, describe: () => describeStatement({ sql: source }) });
            throw error;
        }
        timeStatement({ statement, reporter, describe: () => describeStatement({ sql: source }), sink });
        return statement;
    };
}
