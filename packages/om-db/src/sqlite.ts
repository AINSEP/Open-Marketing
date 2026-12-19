import type { UnitOfWork } from '@open-marketing/contracts';
import type { SqliteClient } from '@jini-ai/core/contracts/storage';
import { sqliteConnectionOf, type SqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { withTransaction } from './transaction.js';
import { translateSqliteError } from './sqlite-errors.js';
import type Database from 'better-sqlite3';
import { PgFoundationError, type PgClient, type PgPool, type QueryResult } from './ports.js';

/** An injected native handle; the server composition root opens and closes it explicitly. */
export interface SqlitePool extends PgPool, UnitOfWork {
    readonly kernel: SqliteKernel<unknown>;
}

/** Bind PostgreSQL-shaped $n parameters by name without rewriting SQL or string literals.
 * @throws PgFoundationError when a value is not a portable SQL scalar.
 * @complexity O(n) time/space for n parameters.
 */
function bindings(required: { values: unknown[] }): Record<string, string | number | bigint | Uint8Array | null> {
    return Object.fromEntries(required.values.map((value, index) => {
        if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || value instanceof Uint8Array) return [String(index + 1), value];
        throw new PgFoundationError({ code: 'invalid_parameter', message: 'SQL parameters must be portable scalar values' });
    }));
}

/** Executes trusted SQL on the injected connection. DDL scripts contain no bound values.
 * @throws PgFoundationError; native causes are retained only at the trusted server boundary.
 * @complexity O(p + c) wrapper time/space for p parameters and c returned cells; engine cost depends on SQL.
 */
async function query<Row extends Record<string, unknown>>(required: { client: SqliteClient; text: string; values?: unknown[]; script?: true }): Promise<QueryResult<Row>> {
    const { client, text, values = [] } = required;
    try {
        if (required.script) {
            if (values.length) throw new PgFoundationError({ code: 'invalid_parameter', message: 'Trusted SQL scripts cannot bind values' });
            client.exec(text);
            return { rows: [], rowCount: null };
        }
        const statement = client.prepare(text);
        const parameters = bindings({ values });
        if (statement.reader) {
            const rows = statement.all(parameters) as Row[];
            return { rows, rowCount: rows.length };
        }
        // The checked statement guarantees safe numbers even though the shared ABI also permits bigint.
        return { rows: [], rowCount: statement.run(parameters).changes as number };
    } catch (cause) {
        const error = translateSqliteError({ cause });
        if (error instanceof PgFoundationError) throw error;
        throw new PgFoundationError({ code: 'query_failed', message: 'SQLite query failed', options: { cause } });
    }
}

/** Adapt one server-owned better-sqlite3 handle to the preserved query/pool port, without opening it.
 * A connection is exclusively leased across awaited transaction bodies. Contending roots wait in FIFO
 * order for the lease instead of sharing a transaction; a root opened from inside the leased kernel
 * transaction fails fast (it would wait on itself). Waiters re-check closed/quarantined state.
 * release(destroy) quarantines an uncertain connection. Neither release nor import closes the handle.
 * @returns An inert pool; callers own lifecycle and native busy_timeout configuration.
 * @example const pool = createSqlitePool({ database: serverOwnedHandle, kernel });
 * @throws PgFoundationError on a closed, busy or quarantined connection.
 * @complexity O(1) factory/lease space; query costs are documented above.
 */
export function createSqlitePool(required: { database: Database.Database; kernel: SqliteKernel<unknown> }): SqlitePool {
    const checked = sqliteConnectionOf({ kernel: required.kernel });
    if (!checked || !('checked' in checked) || checked.checked !== true) {
        throw new PgFoundationError({ code: 'kernel_required', message: 'SQLite composition must inject its checked kernel' });
    }
    let leased = false;
    let quarantined = false;
    const waiting: (() => void)[] = [];
    /** Hand the lease directly to the next FIFO waiter, or free it. @complexity O(1) amortized. */
    const handOff = (): void => {
        const next = waiting.shift();
        if (next) next();
        else leased = false;
    };
    /** Take the lease now or queue for it; nested roots inside the holder's transaction fail fast. */
    const acquire = async (): Promise<void> => {
        if (!leased) { leased = true; return; }
        if (required.kernel.inTransaction()) throw new PgFoundationError({ code: 'connection_busy', message: 'SQLite handle already has a transaction; use its session or schedule work sequentially' });
        await new Promise<void>(grant => { waiting.push(grant); });
    };
    const pool: SqlitePool = {
        kernel: required.kernel,
        async transaction({ work }) {
            return withTransaction({ pool, work: session => work({ session }) });
        },
        async connect(): Promise<PgClient> {
            if (!required.database.open || quarantined) throw new PgFoundationError({ code: 'connection_unavailable', message: 'SQLite handle is closed or quarantined' });
            await acquire();
            if (!required.database.open || quarantined || required.database.inTransaction) {
                handOff();
                throw new PgFoundationError(required.database.inTransaction
                    ? { code: 'connection_busy', message: 'SQLite handle already has a foreign transaction; use its session or schedule work sequentially' }
                    : { code: 'connection_unavailable', message: 'SQLite handle is closed or quarantined' });
            }
            let released = false;
            return {
                async query<Row extends Record<string, unknown>>(input: { text: string; values?: unknown[]; script?: true }): Promise<QueryResult<Row>> {
                    if (released) throw new PgFoundationError({ code: 'connection_released', message: 'SQLite lease has ended' });
                    return required.kernel.run(() => {
                        if (released) throw new PgFoundationError({ code: 'connection_released', message: 'SQLite lease has ended' });
                        return query<Row>({ client: checked, ...input });
                    });
                },
                release(input: { destroy?: boolean }): void {
                    if (released) return;
                    released = true;
                    quarantined = input.destroy === true;
                    handOff();
                },
            };
        },
    };
    return pool;
}
