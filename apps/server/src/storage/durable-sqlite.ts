/** Connection policy for the database files that hold the owner's own work. */
import { DEFAULT_PRAGMAS, openSqliteConnection } from '@jini-ai/db/sqlite';
import type Database from 'better-sqlite3';

/** better-sqlite3 is built to sync a WAL database only at checkpoints (synchronous=NORMAL), so a
 * machine crash can roll back commits that were already reported as saved, such as a just-sent chat
 * turn. FULL syncs the WAL on every commit.
 * @example const native = openDurableSqlite({ filePath, open });
 * @complexity O(1) to open; each later commit costs one sync.
 */
export function openDurableSqlite(required: { filePath: string; open(required: { filePath: string }): Database.Database }): Database.Database {
    return openSqliteConnection(required, { pragmas: [...DEFAULT_PRAGMAS, 'synchronous = FULL'] });
}
