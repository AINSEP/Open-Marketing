import { SqliteClientError } from '@jini-ai/db/sqlite';
import { PgFoundationError } from './ports.js';

const errors = {
    unsafe_integer: { code: 'unsafe_integer', message: 'SQLite integer exceeds the JavaScript safe range' },
    begin_failed: { code: 'begin_failed', message: 'Could not start SQLite transaction' },
    commit_failed: { code: 'commit_failed', message: 'Commit outcome is uncertain, reconcile before retry' },
    rollback_failed: { code: 'rollback_failed', message: 'Kernel rollback failed' },
    quarantined: { code: 'connection_unavailable', message: 'SQLite handle is quarantined' },
    session_expired: { code: 'connection_released', message: 'Transaction session has ended' },
    transaction_busy: { code: 'connection_busy', message: 'SQLite handle already has a transaction' },
} satisfies Record<SqliteClientError['code'], { code: string; message: string }>;

/** Translate checked-client failures at OM boundaries, retaining the original rollback and primary causes. */
export function translateSqliteError({ cause }: { cause: unknown }): unknown {
    if (cause instanceof SqliteClientError) {
        return new PgFoundationError({ ...errors[cause.code], options: { cause: cause.cause } });
    }
    if (!(cause instanceof AggregateError)) return cause;
    const [primary, cleanup] = cause.errors as unknown[];
    if (!(cleanup instanceof SqliteClientError) || cleanup.code !== 'rollback_failed') return cause;

    if (primary instanceof SqliteClientError && primary.code === 'commit_failed') {
        return new PgFoundationError({ ...errors.rollback_failed, options: { cause: new AggregateError([translateSqliteError({ cause: primary }), cleanup.cause]) } });
    }
    const original = primary instanceof PgFoundationError && primary.code === 'transaction_failed' ? primary.cause : primary;
    return new PgFoundationError({ code: 'rollback_failed', message: 'Transaction and kernel rollback failed', options: {
        cause: new AggregateError([original, translateSqliteError({ cause: cleanup })]),
    } });
}
