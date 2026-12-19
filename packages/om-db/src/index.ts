/** Checked SQLite bridge over an injected native handle and its owning Jini kernel. */
export * from './ports.js';
export { withTransaction, type TransactionOptions } from './transaction.js';
export { createCheckedSqliteClient } from '@jini-ai/db/sqlite';
export { createSqlitePool, type SqlitePool } from './sqlite.js';
export { translateSqliteError } from './sqlite-errors.js';
