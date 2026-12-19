import type { SqlSession } from '@open-marketing/contracts';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { sqliteConnectionOf } from '@jini-ai/db/kernel/sqlite';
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
        emit({ observer: observer, event: { operation, status: 'failed', errorClass: errorClass({ cause }) } });
        throw cause;
    }
}
/** Best-effort diagnostic hook; sink failure must not cause duplicate committed work.
 * @complexity O(1), excluding observer.
 */
function emit({ observer, event }: {
    observer: PgObserver | undefined;
    event: PgEvent;
}): void {
    try {
        observer?.(event);
    }
    catch { /* Telemetry is deliberately outside transaction correctness. */ }
}
/** Validate configuration before acquiring a lease; SQLite requires its owning kernel. */
function transactionLimits(required: { pool: PgPool; statementTimeoutMs: number; lockTimeoutMs: number }): void {
    const { pool, statementTimeoutMs, lockTimeoutMs } = required;
    if (statementTimeoutMs !== 30000 || lockTimeoutMs !== 5000) {
        throw new PgFoundationError({ code: 'unsupported_timeout', message: 'Configure SQLite native timeouts at composition; per-transaction overrides are unsupported' });
    }
    if (!pool.kernel) {
        throw new PgFoundationError({ code: 'kernel_required', message: 'SQLite composition must inject its owning Jini kernel' });
    }
}
/** Explicit external query edge; original driver errors stay in cause, not telemetry.
 * @complexity One query, O(1) wrapper space excluding results.
 */
function instrumentClient({ client, observer, lifetime }: {
    client: PgClient;
    observer?: PgObserver;
    lifetime: { active: boolean };
}): PgQueryable & SqlSession {
    return {
        async query<Row extends Record<string, unknown>>({ text, values, script }: {
            text: string;
            values?: unknown[];
            script?: true;
        }): Promise<QueryResult<Row>> {
            assertActive({ lifetime });
            try {
                return await observed({ operation: 'query', observer: observer, work: () => client.query<Row>({ text: text, values: values, script }) });
            }
            catch (cause) {
                if (cause instanceof PgFoundationError) throw cause;
                throw new PgFoundationError({ code: 'query_failed', message: 'Database query failed', options: { cause } });
            }
        },
        async transaction({ work }) {
            assertActive({ lifetime });
            return work({ session: this });
        },
    };
}
/** A retained session must never reach a later request. @complexity O(1). */
function assertActive(required: { lifetime: { active: boolean } }): void {
    if (!required.lifetime.active) throw new PgFoundationError({ code: 'connection_released', message: 'Transaction session has ended' });
}
/** Structural Outcome detection leaves non-Outcome return values unchanged. @complexity O(1). */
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
    transactionLimits({ pool, statementTimeoutMs, lockTimeoutMs });
    let client: PgClient;
    try {
        client = await observed({ operation: 'connect', observer: observer, work: () => pool.connect() });
    }
    catch (cause) {
        throw new PgFoundationError({ code: 'connect_failed', message: 'Database connection failed', options: { cause } });
    }
    const lifetime = { active: true };
    const queryable = instrumentClient({ client, observer, lifetime });
    let destroy = true;
    let primaryFailure: unknown;
    try {
        const result = await observed({ operation: 'transaction', observer, work: () => kernelTransaction({ kernel: pool.kernel!, queryable, work }) });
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
        lifetime.active = false;
        await releaseClient({ client, destroy, primaryFailure, observer });
    }
}

/** Private signal: a returned denial must reach the kernel's rollback path before being restored. */
class OutcomeRollback {
    readonly value: unknown;
    constructor({ value }: { value: unknown }) { this.value = value; }
}

/** Delegate all SQLite control to the injected kernel. Only a successfully rolled-back denial returns.
 * Foreign kernel callbacks are positional by StorageKernel ABI. A failed cleanup keeps both causes.
 * @complexity O(q) body queries; O(1) wrapper space. Nested repository calls use the same kernel.
 */
async function kernelTransaction<T>(required: { kernel: KyselyKernel<unknown>; queryable: PgQueryable & SqlSession; work: (tx: PgQueryable & SqlSession) => Promise<T> }): Promise<T> {
    let denial: OutcomeRollback | undefined;
    const state = { started: false };
    try {
        return await required.kernel.transaction(async () => {
            const result = await kernelBody({ ...required, state });
            if (failedOutcome({ value: result })) {
                denial = new OutcomeRollback({ value: result });
                throw denial;
            }
            return result;
        });
    } catch (cause) {
        if (denial && cause === denial) return denial.value as T;
        const error = translateSqliteError({ cause, failedOutcome: denial?.value });
        if (error instanceof PgFoundationError) throw error;
        // JINI gap: Native BEGIN failures have no typed code; a handle still in a transaction must be evicted.
        const connection = sqliteConnectionOf({ kernel: required.kernel });
        if (!state.started && connection) {
            throw new PgFoundationError(connection.inTransaction
                ? { code: 'query_failed', message: 'SQLite execution failed', options: { cause } }
                : { code: 'begin_failed', message: 'Transaction did not start', options: { cause } });
        }
        throw new PgFoundationError({ code: 'kernel_failed', message: 'Kernel transaction failed; reconcile before retry', options: { cause } });
    }
}

/** Preserve body failure separately from kernel cleanup failure; neither path retries work. */
async function kernelBody<T>(required: { queryable: PgQueryable & SqlSession; work: (tx: PgQueryable & SqlSession) => Promise<T>; state: { started: boolean } }): Promise<T> {
    required.state.started = true;
    try { return await required.work(required.queryable); }
    catch (cause) {
        throw new PgFoundationError({ code: 'transaction_failed', message: 'Transaction body failed; kernel rolls back', options: { cause: translateSqliteError({ cause }) } });
    }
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

/** Closed class names only; never expose driver messages, SQL, values or arbitrary error names. */
function errorClass(required: { cause: unknown }): string {
    let cause = required.cause;
    for (let depth = 0; depth < 6 && cause instanceof Error && cause.cause; depth += 1) cause = cause.cause;
    if (!(cause instanceof Error)) return 'UnknownError';
    return ['SqliteError', 'TypeError', 'RangeError', 'PgFoundationError', 'Error'].includes(cause.name) ? cause.name : 'UnknownError';
}
