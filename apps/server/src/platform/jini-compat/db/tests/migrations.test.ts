import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { loadMigrations, migrationManifest } from '../../../../composition/migrations.js';
import { createCheckedSqliteClient, createSqlitePool } from '@open-marketing/om-db';
import { prepareMigrations, runMigrations } from '../src/migrations.js';

describe('trusted migration scripts and catalogue', () => {
    it('validates, checksums, and executes the same captured SQL', async () => {
        const database = new Database(':memory:');
        const pool = createSqlitePool({ database, kernel: sqliteKernel({ source: createCheckedSqliteClient({ database }) }) });
        const captured = 'CREATE TABLE captured (id TEXT)';
        const readSql = vi.fn(() => 'CREATE TABLE drifted (id TEXT)').mockReturnValueOnce(captured);
        const migrations = [{ version: 1, name: 'first', get sql() { return readSql(); } }];
        try {
            expect(await runMigrations({ pool, migrations })).toEqual({ appliedVersions: [1] });
            const [{ checksum }] = prepareMigrations({ migrations: [{ version: 1, name: 'first', sql: captured }] });
            expect(database.prepare('SELECT checksum FROM om_schema_migrations').all()).toEqual([{ checksum }]);
            expect(database.prepare("SELECT name FROM sqlite_master WHERE name IN ('captured', 'drifted')").all()).toEqual([{ name: 'captured' }]);
            expect(readSql).toHaveBeenCalledTimes(1);
        } finally { database.close(); }
    });
    it('runs commented multi-statement scripts and replays without duplicate writes', async () => {
        const database = new Database(':memory:');
        const pool = createSqlitePool({ database, kernel: sqliteKernel({ source: createCheckedSqliteClient({ database }) }) });
        const first = { version: 1, name: 'first', sql: '-- feature migration\nCREATE TABLE items (id TEXT); INSERT INTO items VALUES (\'one\');' };
        const second = { version: 2, name: 'second', sql: 'CREATE TABLE copied AS SELECT * FROM items;' };
        const migrations = [second, first];
        try {
            expect(await runMigrations({ pool, migrations })).toEqual({ appliedVersions: [1, 2] });
            expect(await runMigrations({ pool, migrations })).toEqual({ appliedVersions: [] });
            expect(database.prepare('SELECT * FROM items').all()).toEqual([{ id: 'one' }]);
            expect(database.prepare('SELECT * FROM copied').all()).toEqual([{ id: 'one' }]);
            expect(database.prepare('SELECT version, name, checksum FROM om_schema_migrations ORDER BY version').all()).toEqual(prepareMigrations({ migrations }).map(({ version, name, checksum }) => ({ version, name, checksum })));
            await expect(runMigrations({ pool, migrations: [first, { ...second, sql: second.sql + '\n-- drift' }] })).rejects.toMatchObject({ code: 'transaction_failed', cause: { code: 'migration_drift' } });
        } finally { database.close(); }
    });
    it.each([
        ['LF', '\n', '\r\n'],
        ['CRLF', '\r\n', '\n'],
        ['CRLF', '\r\n', '\r\n'],
    ])('opens a database recorded from %s files with either checkout, without rewriting it', async (_label, recorded, current) => {
        const database = new Database(':memory:');
        const pool = createSqlitePool({ database, kernel: sqliteKernel({ source: createCheckedSqliteClient({ database }) }) });
        const text = ({ newline }: { newline: string }) => ['-- feature migration', 'CREATE TABLE items (id TEXT);', ''].join(newline);
        const migration = ({ sql }: { sql: string }) => ({ version: 1, name: 'first', sql });
        const checksum = createHash('sha256').update(text({ newline: recorded })).digest('hex');
        try {
            await runMigrations({ pool, migrations: [migration({ sql: text({ newline: recorded }) })] });
            database.prepare('UPDATE om_schema_migrations SET checksum = ?').run(checksum);
            expect(await runMigrations({ pool, migrations: [migration({ sql: text({ newline: current }) })] })).toEqual({ appliedVersions: [] });
            expect(database.prepare('SELECT checksum FROM om_schema_migrations').all()).toEqual([{ checksum }]);
            await expect(runMigrations({ pool, migrations: [migration({ sql: text({ newline: current }) + '-- drift' })] })).rejects.toMatchObject({ cause: { code: 'migration_drift' } });
        } finally { database.close(); }
    });
    it('rolls back statements and ledger after a failure within one script', async () => {
        const database = new Database(':memory:');
        const pool = createSqlitePool({ database, kernel: sqliteKernel({ source: createCheckedSqliteClient({ database }) }) });
        try {
            await expect(runMigrations({ pool, migrations: [{ version: 1, name: 'broken', sql: '-- comment\nCREATE TABLE items (id TEXT); INSERT INTO missing VALUES (1);' }] })).rejects.toMatchObject({ code: 'transaction_failed' });
            expect(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([]);
            expect(await pool.transaction({ work: async () => 'available' })).toBe('available');
        } finally { database.close(); }
    });
    it.each(['gap', 'name', 'unknown'])('rejects %s history before pending SQL runs', async mode => {
        const database = new Database(':memory:');
        const pool = createSqlitePool({ database, kernel: sqliteKernel({ source: createCheckedSqliteClient({ database }) }) });
        const first = { version: 1, name: 'first', sql: 'CREATE TABLE first (id TEXT)' };
        const second = { version: 2, name: 'second', sql: 'CREATE TABLE second (id TEXT)' };
        try {
            await runMigrations({ pool, migrations: [second] });
            if (mode === 'name') database.exec("UPDATE om_schema_migrations SET name = 'changed'");
            if (mode === 'unknown') database.exec('UPDATE om_schema_migrations SET version = 3');
            const migrations = mode === 'gap' ? [first, second] : [second, { ...first, version: 4 }];
            await expect(runMigrations({ pool, migrations })).rejects.toMatchObject({ code: 'transaction_failed', cause: { code: 'migration_drift' } });
            expect(database.prepare("SELECT name FROM sqlite_master WHERE name = 'first'").all()).toEqual([]);
            expect(database.prepare('SELECT COUNT(*) AS count FROM om_schema_migrations').get()).toEqual({ count: 1 });
            expect(database.inTransaction).toBe(false);
        } finally { database.close(); }
    });
    it('rejects duplicate and partially invalid batches before connecting', async () => {
        const database = new Database(':memory:');
        const pool = createSqlitePool({ database, kernel: sqliteKernel({ source: createCheckedSqliteClient({ database }) }) });
        const connect = vi.spyOn(pool, 'connect');
        const first = { version: 1, name: 'first', sql: 'CREATE TABLE first (id TEXT)' };
        try {
            await expect(runMigrations({ pool, migrations: [first, first] })).rejects.toMatchObject({ code: 'duplicate_migration' });
            await expect(runMigrations({ pool, migrations: [first, { version: 2, name: 'second', sql: '' }] })).rejects.toMatchObject({ code: 'invalid_migration' });
            expect(connect).not.toHaveBeenCalled();
            expect(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([]);
        } finally { database.close(); }
    });
    it('requires explicit script mode and forbids bound script values', async () => {
        const database = new Database(':memory:');
        const client = await createSqlitePool({ database, kernel: sqliteKernel({ source: createCheckedSqliteClient({ database }) }) }).connect();
        try {
            await expect(client.query({ text: 'CREATE TABLE a (id TEXT); CREATE TABLE b (id TEXT);' })).rejects.toMatchObject({ code: 'query_failed' });
            await expect(client.query({ text: 'CREATE TABLE a (id TEXT)', script: true, values: ['bound'] })).rejects.toMatchObject({ code: 'invalid_parameter' });
            expect(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([]);
        } finally { client.release({}); database.close(); }
    });
    it('fixes every identity and global version, excluding historical spine', async () => {
        const paths: string[] = [];
        const migrations = await loadMigrations({ readSql: async ({ path }) => { paths.push(path); return '-- fixture\nSELECT 1;'; } });
        expect(migrations.map(item => [item.version, item.name])).toEqual([
            [1, 'workspaces-1'], [2, 'policy-1'], [3, 'audit-1'], [4, 'audit-2'],
            [5, 'credentials-1'], [6, 'safety-1'], [7, 'jobs-1'], [8, 'media-library-1'],
            [9, 'creative-1'], [10, 'campaigns-1'], [11, 'measure-1'], [12, 'measure-2'],
            [13, 'forms-1'], [14, 'contacts-1'], [15, 'web-events-1'], [16, 'privacy-1'], [17, 'server-1'], [18, 'server-2'],
            [19, 'safety-2'], [20, 'server-3'], [21, 'server-4'], [22, 'server-5'],
            [23, 'leads-1'], [24, 'server-6'], [25, 'measure-3'], [26, 'brand-1'], [27, 'measure-4'], [28, 'measure-5'], [29, 'measure-6'],
            [30, 'server-7'], [31, 'server-8'], [32, 'server-9'], [33, 'media-library-2'], [34, 'leads-2'], [35, 'server-10'],
            [36, 'leads-3'], [37, 'server-11'], [38, 'server-12'], [39, 'server-13'], [40, 'server-14'], [41, 'server-15'],
            [42, 'server-16'], [43, 'leads-4'], [44, 'workspaces-2'], [45, 'server-17'], [46, 'server-18'], [47, 'server-19'],
            [48, 'server-20'], [49, 'server-21'], [50, 'server-22'], [51, 'server-23'], [52, 'safety-3'], [53, 'server-24'], [54, 'server-25'],
            [55, 'server-26'], [56, 'server-27'], [57, 'jobs-2'],
        ]);
        expect(paths).toEqual(migrationManifest.map(item => item.path));
        expect(paths.join(' ')).not.toContain('spine');
        expect(() => prepareMigrations({ migrations: [migrations[0], migrations[0]] })).toThrow('Migration versions must be unique');
        await expect(loadMigrations({ readSql: async () => '' })).rejects.toMatchObject({ code: 'invalid_migration' });
    });
    it('rejects duplicate feature/local identities before reading SQL', async () => {
        const entries = migrationManifest as unknown as Array<typeof migrationManifest[number]>;
        entries.push(entries[0]);
        let reads = 0;
        try {
            await expect(loadMigrations({ readSql: async () => { reads++; return 'SELECT 1'; } })).rejects.toMatchObject({ code: 'duplicate_migration' });
            expect(reads).toBe(0);
        } finally { entries.pop(); }
    });
    it('loads and replays the actual feature catalogue on throwaway SQLite', async () => {
        const database = new Database(':memory:');
        database.pragma('foreign_keys = ON');
        const pool = createSqlitePool({ database, kernel: sqliteKernel({ source: createCheckedSqliteClient({ database }) }) });
        const root = new URL('../../../../../../../', import.meta.url);
        try {
            const migrations = await loadMigrations({ readSql: ({ path }) => readFile(new URL(path, root), 'utf8') });
            expect(await runMigrations({ pool, migrations })).toEqual({ appliedVersions: migrationManifest.map(item => item.version) });
            expect(await runMigrations({ pool, migrations })).toEqual({ appliedVersions: [] });
            expect(database.prepare('SELECT COUNT(*) AS count FROM om_schema_migrations').get()).toEqual({ count: migrationManifest.length });
        } finally { database.close(); }
    });
});
