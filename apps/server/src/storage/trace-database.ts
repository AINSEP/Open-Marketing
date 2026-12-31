import { realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';

function canonicalPath({ path }: { path: string }): string {
    try { return realpathSync(path); }
    catch { /* The trace file may not exist yet. Resolve aliases in its parent too. */ }
    try { return join(realpathSync(dirname(path)), basename(path)); }
    catch { /* A missing database may not have a real path yet. */ return resolve(path); }
}

function fileIdentity({ path }: { path: string }) {
    try { return statSync(path, { bigint: true, throwIfNoEntry: false }); }
    catch { /* An unreadable file cannot establish shared identity. */ return undefined; }
}

export function sameDatabaseFile({ path, appDb }: { path: string; appDb: string }): boolean {
    if (canonicalPath({ path }) === canonicalPath({ path: appDb })) return true;
    const app = fileIdentity({ path: appDb });
    const trace = fileIdentity({ path });
    return app !== undefined && trace !== undefined && app.dev === trace.dev && app.ino === trace.ino;
}

export type OpenSqlite = (required: { path: string }) => Database.Database;
type Binding = string | number | bigint | null | Uint8Array;
type Statement = { sql: string; params?: readonly Binding[] };

function rollbackTraceMigration({ db, error }: { db: Database.Database; error: unknown }): never {
    try { if (db.inTransaction) db.exec('ROLLBACK'); }
    catch (rollbackError) { throw new AggregateError([error, rollbackError], 'Could not roll back trace migration'); }
    throw error;
}

/** The provider owns its connection. Explicit transactions allow its asynchronous migration callback. */
export function traceOpener({ openSqlite, appDb }: { openSqlite: OpenSqlite; appDb: string }) {
    return ({ path }: { path: string }) => {
        if (sameDatabaseFile({ path, appDb })) throw new Error('The trace path must be separate from the application database');
        const db = openSqlite({ path });
        return {
            exec: ({ sql }: { sql: string }) => { db.exec(sql); },
            run: ({ sql, params = [] }: Statement) => Number(db.prepare(sql).run(...params).changes),
            query: ({ sql, params = [] }: Statement) => db.prepare<Binding[], Record<string, unknown>>(sql).all(...params),
            async transaction<T>({ work }: { work: () => T | Promise<T> }) {
                db.exec('BEGIN IMMEDIATE');
                try {
                    const value = await work();
                    db.exec('COMMIT');
                    return value;
                } catch (error) { rollbackTraceMigration({ db, error }); }
            },
            close() { if (db.open) db.close(); },
        };
    };
}

/** A trace path may name a new or empty file, or an earlier trace. Any other file is refused, read-only, so it stays as it was. */
export function assertTraceDestination({ path }: { path: string }): void {
    if (!fileIdentity({ path })?.size) return;
    let tables: unknown[];
    try {
        const db = new Database(path, { readonly: true, fileMustExist: true });
        try { tables = db.prepare('SELECT name FROM sqlite_master').pluck().all(); }
        finally { db.close(); }
    } catch (error) { throw new Error('OM_TRACE_PATH could not be read as a trace file; choose a new file', { cause: error }); }
    if (tables.length && !['spans', 'tool_calls'].every(table => tables.includes(table)))
        throw new Error('OM_TRACE_PATH names a database that is not a trace file; choose a new or empty file');
}
