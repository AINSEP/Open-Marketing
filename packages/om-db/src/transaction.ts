import type { SqlSession } from '@open-marketing/contracts';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { sqliteConnectionOf } from '@jini-ai/db/kernel/sqlite';
import { SqliteClientError, withSqliteTransaction, type CheckedSqliteClient, type TransactionSession } from '@jini-ai/db/sqlite';
import { translateSqliteError } from './sqlite-errors.js';
import { PgFoundationError, type PgClient, type PgEvent, type PgObserver, type PgPool, type PgQueryable, type QueryResult } from './ports.js';
/** SQLite's sync driver cannot enforce statement deadlines here: configure native busy_timeout
 * at composition and bound trusted SQL/body work.
 * Explicit SQLite timeout overrides are rejected rather than silently ignored.
 */
export interface TransactionOptions {
    statementTimeoutMs?: number;
    lockTimeoutMs?: number;
    observer?: PgObserver;
}
/** Runs an effect without allowing instrumentation failure to affect its result.
 * @complexity O(1) overhead, excluding the injected operation.
 */
async function observed<T>({ operation, observer, work }: {
    operation: PgEvent['operation'];
    observer: PgObserver | undefined;
    work: () => Promise<T>;
}): Promise<T> {
    emit({ observer: observer, event: { operation, status: 'started' } });
    try {
        const value = await work();
        emit({ observer: observer, event: { operation, status: 'succeeded' } });
        return value;
    }
    catch (cause) {
        emit({ observer, event: { operation, status: 'failed' }, cause });
        throw cause;
    }
}
/** Best-effort diagnostic hook; sink failure must not cause duplicate committed work.
 * @complexity O(1), excluding observer.
 */
function emit({ observer, event, cause }: {
    observer: PgObserver | undefined;
    event: PgEvent;
    cause?: unknown;
}): void {
    if (!observer) return;
    try {
        const signal = event.status === 'failed' ? { ...event, errorClass: errorClass({ cause }) } : event;
        void Promise.resolve(observer(signal)).catch(() => /* Observer rejection cannot change transaction correctness. */ undefined);
    }
    catch { /* Telemetry is deliberately outside transaction correctness. */ }
}
/** Validate configuration before acquiring a lease; SQLite requires its owning kernel. */
function transactionKernel(required: { pool: PgPool; statementTimeoutMs: number; lockTimeoutMs: number }): KyselyKernel<unknown> {
    const { pool, statementTimeoutMs, lockTimeoutMs } = required;
    if (statementTimeoutMs !== 30000 || lockTimeoutMs !== 5000) {
        throw new PgFoundationError({ code: 'unsupported_timeout', message: 'Configure SQLite native timeouts at composition; per-transaction overrides are unsupported' });
    }
    if (!pool.kernel) {
        throw new PgFoundationError({ code: 'kernel_required', message: 'SQLite composition must inject its owning Jini kernel' });
    }
    return pool.kernel;
}
/** Resolve the exact client registered by the kernel. */
export function checkedConnection({ kernel }: { kernel: KyselyKernel<unknown> }): CheckedSqliteClient {
    const client = sqliteConnectionOf({ kernel });
    if (!client || !('checked' in client) || client.checked !== true) {
        throw new PgFoundationError({ code: 'kernel_required', message: 'SQLite composition must inject its checked kernel' });
    }
    return client as CheckedSqliteClient;
}

/** Use Jini's join operation to guard both entry points of the OM SQL session. */
function instrumentClient({ checked, client, observer, session }: {
    checked: CheckedSqliteClient;
    client: PgClient;
    observer?: PgObserver;
    session: TransactionSession;
}): PgQueryable & SqlSession {
    const queryable: PgQueryable & SqlSession = {
        async query<Row extends Record<string, unknown>>(input: {
            text: string;
            values?: unknown[];
            script?: true;
        }): Promise<QueryResult<Row>> {
            try {
                return await session.transaction({ work: () => observed({ operation: 'query', observer, work: () => client.query<Row>(input) }) });
            } catch (cause) {
                const error = translateSqliteError({ cause });
                if (error instanceof PgFoundationError) throw error;
                throw new PgFoundationError({ code: 'query_failed', message: 'Database query failed', options: { cause } });
            }
        },
        async transaction({ work }) {
            try {
                return await session.transaction({ work: () => {
                    if (!checked.inTransaction) throw new SqliteClientError({ code: 'session_expired' });
                    return work({ session: queryable });
                } });
            }
            catch (cause) { throw translateSqliteError({ cause }); }
        },
    };
    return queryable;
}
/** Detect a rolled-back result for release error reporting. Jini controls the rollback. @complexity O(1). */
function failedOutcome(required: { value: unknown }): boolean {
    return typeof required.value === 'object' && required.value !== null && 'ok' in required.value && required.value.ok === false;
}
/** Execute and commit work on one connection. Body throws and returned failed Outcomes roll back; uncertain commits evict the client
 * and are NEVER retried. A callback must not retain the client, issue BEGIN/COMMIT, or launch unawaited work.
 * @example await withTransaction({ pool, work: tx => tx.query({ text: 'SELECT $1 AS value', values: [1] }) });
 * @returns Original callback value after commit or successful denial rollback. Nested session calls join; the outer caller decides the final Outcome.
 * @throws PgFoundationError with a cause; commit_failed means the outcome may be committed.
 * @complexity O(q) driver calls for q body queries; constant wrapper space.
 */
export async function withTransaction<T>({ pool, work }: {
    pool: PgPool;
    work: (tx: PgQueryable & SqlSession) => Promise<T>;
}, { statementTimeoutMs = 30000, lockTimeoutMs = 5000, observer }: TransactionOptions = {}): Promise<T> {
    const kernel = transactionKernel({ pool, statementTimeoutMs, lockTimeoutMs });
    const checked = checkedConnection({ kernel });
    let client: PgClient;
    try {
        client = await observed({ operation: 'connect', observer: observer, work: () => pool.connect() });
    }
    catch (cause) {
        const error = translateSqliteError({ cause });
        if (error instanceof PgFoundationError) throw error;
        throw new PgFoundationError({ code: 'connect_failed', message: 'Database connection failed', options: { cause } });
    }
    let destroy = true;
    let primaryFailure: unknown;
    try {
        const result = await observed({ operation: 'transaction', observer, work: () => rootTransaction({ kernel, checked, client, observer, work }) });
        if (failedOutcome({ value: result })) primaryFailure = result;
        destroy = false;
        return result;
    }
    catch (cause) {
        primaryFailure = cause;
        if (cause instanceof PgFoundationError && ['transaction_failed', 'begin_failed'].includes(cause.code))
            destroy = false;
        throw cause;
    }
    finally {
        await releaseClient({ client, destroy, primaryFailure, observer });
    }
}

/** Run the root while the pool holds the turn. The checked session owns expiry and Outcome rollback. */
async function rootTransaction<T>(required: {
    kernel: KyselyKernel<unknown>;
    checked: CheckedSqliteClient;
    client: PgClient;
    observer?: PgObserver;
    work: (tx: PgQueryable & SqlSession) => Promise<T>;
}): Promise<T> {
    const { checked, kernel, client, observer, work } = required;
    let started = false;
    try {
        return await withSqliteTransaction({ client: checked, kernel, work: async ({ session }) => {
            started = true;
            try {
                const result = await work(instrumentClient({ checked, client, observer, session }));
                if (!checked.inTransaction && !failedOutcome({ value: result })) throw new SqliteClientError({ code: 'session_expired' });
                return result;
            }
            catch (cause) {
                throw new PgFoundationError({ code: 'transaction_failed', message: 'Transaction body failed; kernel rolls back', options: { cause: translateSqliteError({ cause }) } });
            }
        } }, { rollbackOnFailedOutcome: true });
    } catch (cause) {
        throw transactionError({ cause, started, inTransaction: checked.inTransaction });
    }
}

function transactionError({ cause, started, inTransaction }: { cause: unknown; started: boolean; inTransaction: boolean }): unknown {
    const error = translateSqliteError({ cause });
    if (error instanceof PgFoundationError) return error;
    // JINI gap: Native BEGIN failures have no typed code; a handle still in a transaction must be evicted.
    if (!started) return new PgFoundationError(inTransaction
        ? { code: 'query_failed', message: 'SQLite execution failed', options: { cause } }
        : { code: 'begin_failed', message: 'Transaction did not start', options: { cause } });
    return new PgFoundationError({ code: 'kernel_failed', message: 'Kernel transaction failed; reconcile before retry', options: { cause } });
}

/** Preserve committed/failed outcome precedence even when connection release also fails. */
async function releaseClient(required: { client: PgClient; destroy: boolean; primaryFailure: unknown; observer: PgObserver | undefined }): Promise<void> {
 const { client, destroy, primaryFailure, observer } = required;
        try {
            await observed({ operation: 'release', observer: observer, work: async () => client.release({ destroy: destroy || undefined }) });
        }
        catch (cleanup) {
            if (primaryFailure) {
                throw new PgFoundationError({ code: 'release_after_failure', message: 'Transaction failed and connection release also failed', options: {
                        cause: new AggregateError([primaryFailure, cleanup]),
                    } });
            }
            throw new PgFoundationError({ code: 'release_after_commit', message: 'Transaction COMMITTED but release failed; do not retry work', options: { cause: cleanup } });
        }
}

const foundationCodes = new Set([
    'unsafe_integer', 'invalid_parameter', 'unsupported_timeout', 'kernel_required',
    'connection_unavailable', 'connection_released', 'connection_busy', 'connect_failed',
    'query_failed', 'transaction_failed', 'begin_failed', 'commit_failed', 'rollback_failed',
    'kernel_failed', 'release_after_failure', 'release_after_commit',
]);

/** Follow at most six causes, keeping the deepest known foundation code seen on the way. */
function deepestCause(required: { cause: unknown }): { cause: unknown; foundationCode: string | undefined } {
    let cause = required.cause;
    let foundationCode: string | undefined;
    for (let depth = 0; depth <= 6 && cause instanceof Error; depth += 1) {
        const typed = translateSqliteError({ cause });
        if (typed instanceof PgFoundationError && foundationCodes.has(typed.code)) foundationCode = typed.code;
        if (depth === 6 || !cause.cause) break;
        cause = cause.cause;
    }
    return { cause, foundationCode };
}

/** Closed class names and known codes only. Messages and driver inputs stay inside the boundary. */
function errorClass(required: { cause: unknown }): string {
    const { cause, foundationCode } = deepestCause(required);
    if (!(cause instanceof Error)) return foundationCode ? `PgFoundationError.${foundationCode}` : 'UnknownError';
    const name = ['SqliteError', 'TypeError', 'RangeError', 'PgFoundationError', 'Error'].includes(cause.name) ? cause.name : 'UnknownError';
    const code = 'code' in cause && typeof cause.code === 'string' && /^SQLITE_[A-Z_]+$/.test(cause.code) ? cause.code : undefined;
    if (code) return `${name}.${code}`;
    return foundationCode ? `PgFoundationError.${foundationCode}` : name;
}
