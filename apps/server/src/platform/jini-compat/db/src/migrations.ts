import { assertValidSteps, hasLedger, migrate, MigrationChecksumError, sourceChecksum, UnknownAppliedMigrationError, type LegacyLedgerMapping } from '@jini-ai/db/migrate';
import { PgFoundationError, translateSqliteError, type PgClient, type PgEvent, type PgObserver, type PgPool, type TransactionOptions } from '@open-marketing/om-db';
/** Trusted, transaction-compatible SQL only: no transaction control, concurrent indexes or external effects. */
export interface Migration {
    version: number;
    name: string;
    sql: string;
    /** Keep the immutable checksum and ledger position when a plugin now initializes its own store. */
    historical?: boolean;
}
/** UTF-8 SQL checksum over LF line endings; changing an applied migration is rejected, not silently repaired. */
export interface PreparedMigration extends Migration {
    checksum: string;
}
const preparedSnapshot = Symbol('prepared migrations');
export type MigrationSnapshot = readonly Readonly<PreparedMigration>[] & { readonly [preparedSnapshot]: true };
/** Validate and snapshot the whole batch before opening a connection. No partial-valid batches execute.
 * @example prepareMigrations({ migrations: [{ version: 1, name: 'spine', sql: 'CREATE TABLE ...' }] });
 * @throws PgFoundationError on duplicate, invalid or oversized inputs.
 * @complexity O(n log n + b) time and O(n + b) space, n <= 1000 migrations, b <= 16 MiB SQL.
 *
 */
export function prepareMigrations({ migrations }: {
    migrations: readonly Migration[];
}): MigrationSnapshot {
    if (migrations.length > 1000)
        throw new PgFoundationError({ code: 'invalid_migration', message: 'At most 1000 migrations are supported' });
    const prepared = migrations.map(prepareMigration).sort((a, b) => a.version - b.version);
    const versions = new Set(prepared.map((migration) => migration.version));
    if (versions.size !== prepared.length)
        throw new PgFoundationError({ code: 'duplicate_migration', message: 'Migration versions must be unique' });
    const names = new Set(prepared.map(migration => migration.name));
    if (names.size !== prepared.length)
        throw new PgFoundationError({ code: 'duplicate_migration', message: 'Migration names must be unique' });
    const totalBytes = prepared.reduce((sum, migration) => sum + Buffer.byteLength(migration.sql), 0);
    if (totalBytes > 16 * 1024 * 1024)
        throw new PgFoundationError({ code: 'invalid_migration', message: 'Migration batch exceeds 16 MiB' });
    return Object.freeze(Object.assign(prepared, { [preparedSnapshot]: true as const }));
}
/** Hash a validated migration without trusting caller-provided digests.
 * @complexity O(b) time/space for b <= 1 MiB SQL.
 */
function prepareMigration({ version, name, sql, historical }: Migration): Readonly<PreparedMigration> {
    if (!Number.isSafeInteger(version) || version < 1) {
        throw new PgFoundationError({ code: 'invalid_migration', message: 'Migration version must be a positive safe integer' });
    }
    if (!/^[a-z][a-z0-9_-]{0,99}$/.test(name)) {
        throw new PgFoundationError({ code: 'invalid_migration', message: 'Migration name must be a short lowercase identifier' });
    }
    if (!sql.trim() || Buffer.byteLength(sql) > 1024 * 1024) {
        throw new PgFoundationError({ code: 'invalid_migration', message: 'Migration SQL must contain 1 byte to 1 MiB' });
    }
    return Object.freeze({ version, name, sql, ...(historical && { historical }), checksum: sourceChecksum({ text: withLf({ sql }) }) });
}
function withLf({ sql }: { sql: string }): string {
    return sql.replaceAll('\r\n', '\n');
}

/** A checkout can ship one SQL file as LF or CRLF, and a database keeps the hash of whichever first applied it.
 * A recorded hash of either form stands for this migration; any other value stays in place and is refused as drift.
 * Stored rows are never rewritten.
 */
async function acceptRecordedLineEndings<Step extends { checksum: string }>({ kernel, query, migrations, steps }: {
    kernel: NonNullable<PgPool['kernel']>;
    query: PgClient['query'];
    migrations: MigrationSnapshot;
    steps: Step[];
}): Promise<Step[]> {
    if (!await hasLedger({ kernel, ledgerTable: 'om_schema_migrations' })) return steps;
    const { rows } = await query({ text: 'SELECT version, checksum FROM om_schema_migrations' });
    const recorded = new Map(rows.map(row => [Number(row.version), String(row.checksum)]));
    return steps.map((step, index) => {
        const { sql, version } = migrations[index];
        const stored = recorded.get(version);
        const lf = withLf({ sql });
        const accepted = [sql, lf, lf.replaceAll('\n', '\r\n')].map(text => sourceChecksum({ text }));
        return stored !== undefined && accepted.includes(stored) ? { ...step, checksum: stored } : step;
    });
}
function migrationId({ index, name }: { index: number; name: string }): string {
    return String(index + 1).padStart(4, '0') + '_' + name.replaceAll('-', '_');
}

/** Jini owns the legacy ledger. SQLite still executes the whole supplied script, including trigger bodies. */
function migrationBatch({ migrations, query, observer }: { migrations: MigrationSnapshot; query: PgClient['query']; observer?: PgObserver }) {
    const steps = migrations.map(({ sql, name, checksum, historical }, index) => ({ id: migrationId({ index, name }), checksum, async up() {
        if (historical) return;
        await query({ text: sql, script: true });
        observeMigration({ observer, event: { operation: 'query', status: 'succeeded' } });
    } }));
    const legacyLedger: LegacyLedgerMapping = {
        columns: { version: 'version', name: 'name', checksum: 'checksum', appliedAt: 'applied_at' },
        identities: Object.fromEntries(steps.map(({ id }, index) => [id, { version: migrations[index].version, name: migrations[index].name }])),
    };
    return { steps, legacyLedger };
}

function observeMigration({ observer, event }: { observer?: PgObserver; event: PgEvent }): void {
    try { observer?.(event); } catch { /* Migration outcome is independent of diagnostics. */ }
}

/** Jini refuses unknown steps. A version above our highest one means the data came from a newer release. */
export function isNewerDatabase({ cause }: { cause: unknown }): boolean {
    if (!(cause instanceof PgFoundationError) || !(cause.cause instanceof PgFoundationError)) return false;
    return cause.cause.cause instanceof NewerDatabaseError;
}

class NewerDatabaseError extends Error {}

/** Maintain the public migration-drift code for Jini's typed checksum and legacy prefix failures. */
function migrationCause({ cause, highestVersion }: { cause: unknown; highestVersion: number }): unknown {
    if (cause instanceof UnknownAppliedMigrationError && cause.ids.some(id => Number(/^legacy:(\d+):/.exec(id)?.[1]) > highestVersion)) {
        return new PgFoundationError({ code: 'migration_drift', message: 'Database was written by a newer release',
            options: { cause: new NewerDatabaseError('Database migrations are newer than this release', { cause }) } });
    }
    const drift = cause instanceof UnknownAppliedMigrationError || cause instanceof MigrationChecksumError || (cause instanceof Error
        && (cause.message === 'recorded migration history is not an ordered prefix' || /^legacy migration name drift at version \d+$/.test(cause.message)));
    return drift ? new PgFoundationError({ code: 'migration_drift', message: 'Applied migration history does not match this release', options: { cause } }) : cause;
}

/** Run one Jini-owned migration batch on the same leased kernel and persisted OM ledger. */
export async function runMigrations({ pool, migrations }: { pool: PgPool; migrations: readonly Migration[] }, options: TransactionOptions = {}): Promise<{ appliedVersions: number[] }> {
    const prepared = preparedSnapshot in migrations ? migrations as MigrationSnapshot : prepareMigrations({ migrations });
    const { kernel } = pool;
    if (!kernel) throw new PgFoundationError({ code: 'kernel_required', message: 'SQLite composition must inject its owning Jini kernel' });
    const { observer, statementTimeoutMs = 30000, lockTimeoutMs = 5000 } = options;
    if (statementTimeoutMs !== 30000 || lockTimeoutMs !== 5000)
        throw new PgFoundationError({ code: 'unsupported_timeout', message: 'Configure SQLite native timeouts at composition; per-transaction overrides are unsupported' });
    // Step callbacks run only after migration admission and leasing the SQL connection.
    let client: PgClient;
    const { steps, legacyLedger } = migrationBatch({ migrations: prepared, query: input => client.query(input), observer });
    assertValidSteps({ steps });
    client = await pool.connect();
    let destroy = false;
    observeMigration({ observer, event: { operation: 'transaction', status: 'started' } });
    try {
        const accepted = await acceptRecordedLineEndings({ kernel, query: input => client.query(input), migrations: prepared, steps });
        const report = await migrate({ kernel, steps: accepted, ledgerTable: 'om_schema_migrations' }, { atomicity: 'batch', historyCheck: 'ordered-prefix', legacyLedger });
        observeMigration({ observer, event: { operation: 'transaction', status: 'succeeded' } });
        return { appliedVersions: report.applied.map(id => legacyLedger.identities[id].version) };
    } catch (cause) {
        const error = translateSqliteError({ cause });
        destroy = error instanceof PgFoundationError && ['commit_failed', 'rollback_failed'].includes(error.code);
        observeMigration({ observer, event: { operation: 'transaction', status: 'failed', errorClass: 'migration_failed' } });
        throw new PgFoundationError({ code: 'transaction_failed', message: 'Migration transaction failed', options: { cause: migrationCause({ cause: error, highestVersion: prepared.at(-1)?.version ?? 0 }) } });
    } finally { client.release({ destroy }); }
}
