import { mkdtemp, readdir, rm, copyFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { createDatabaseBackup } from '../src/composition/database-backup.js';

const schedule = () => () => {};

it('keeps verified UTC copies, skips low space and can restore a copy with committed WAL writes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'database-backup-'));
    const appDb = join(directory, 'live.sqlite');
    const native = new Database(appDb);
    const copies = join(directory, 'database-backups');
    const checkSpace = vi.fn(async () => ({ ok: true }));
    let now = Date.UTC(2026, 0, 1);
    const backup = createDatabaseBackup({ appDb, native, now: () => now, schedule, checkSpace });
    try {
        native.pragma('journal_mode = WAL');
        native.exec('CREATE TABLE records (value TEXT); INSERT INTO records VALUES (\'before snapshot\')');
        for (const day of [1, 2, 3, 4, 4]) {
            now = Date.UTC(2026, 0, day);
            await backup.runOnce();
        }
        expect((await readdir(copies)).sort()).toEqual([
            'backup-2026-01-02.sqlite', 'backup-2026-01-03.sqlite', 'backup-2026-01-04.sqlite',
        ]);
        expect(checkSpace).toHaveBeenCalledTimes(4);
        native.exec('DELETE FROM records');
        const recovery = join(directory, 'recovery');
        await mkdir(recovery);
        const restored = join(recovery, 'live.sqlite');
        await copyFile(join(copies, 'backup-2026-01-04.sqlite'), restored);
        const reopened = new Database(restored);
        try { expect(reopened.prepare('SELECT value FROM records').all()).toEqual([{ value: 'before snapshot' }]); }
        finally { reopened.close(); }

        now = Date.UTC(2026, 0, 5);
        await writeFile(join(copies, '.backup-pending'), 'interrupted staging');
        checkSpace.mockImplementationOnce(async () => {
            expect(await readdir(copies)).not.toContain('.backup-pending');
            return { ok: false };
        });
        await backup.runOnce();
        expect(await backup.read()).toMatchObject({ ok: true, value: { status: 'low-space', lastBackupDay: '2026-01-04' } });
        expect(await readdir(copies)).toHaveLength(3);

        expect(await backup.set({ enabled: true, keep: 2 })).toMatchObject({ ok: true });
        await backup.runOnce();
        expect((await readdir(copies)).sort()).toEqual(['backup-2026-01-04.sqlite', 'backup-2026-01-05.sqlite']);
        expect(await backup.set({ enabled: false, keep: 2 })).toMatchObject({ ok: true });
        const restarted = createDatabaseBackup({ appDb, native, now: () => Date.UTC(2026, 0, 6), schedule, checkSpace });
        try {
            await restarted.runOnce();
            expect(await restarted.read()).toMatchObject({ ok: true, value: { enabled: false, keep: 2 } });
            expect(await readdir(copies)).toHaveLength(2);
        } finally { await restarted.stop(); }
    } finally {
        await backup.stop();
        native.close();
        await rm(directory, { recursive: true, force: true });
    }
});

it.each(['damaged', ''])('does not report a damaged daily copy as saved after restart (%j)', async contents => {
    const directory = await mkdtemp(join(tmpdir(), 'backup-restart-'));
    const appDb = join(directory, 'live.sqlite');
    const native = new Database(appDb);
    const copies = join(directory, 'database-backups');
    const backup = createDatabaseBackup({ appDb, native, now: () => Date.UTC(2026, 0, 2), schedule });
    try {
        await mkdir(copies, { mode: 0o700 });
        native.exec('CREATE TABLE records (value TEXT)');
        const expired = 'backup-2026-01-01.sqlite';
        await native.backup(join(copies, expired));
        const sidecars = ['-journal', '-wal', '-shm'].map(suffix => expired + suffix);
        for (const name of sidecars) await writeFile(join(copies, name), 'expired');
        expect(await readdir(copies)).toEqual(expect.arrayContaining(sidecars));
        await writeFile(join(copies, 'backup-2026-01-02.sqlite'), contents);
        await backup.set({ enabled: true, keep: 1 });
        await backup.runOnce();
        expect(await backup.read()).toMatchObject({ value: { status: 'failed', lastBackupDay: null } });
        expect(await readdir(copies)).toEqual(expect.arrayContaining([expired, ...sidecars]));
    } finally {
        await backup.stop();
        native.close();
        await rm(directory, { recursive: true, force: true });
    }
});

it('rechecks a daily copy damaged after verification in the same process', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'backup-damage-'));
    const appDb = join(directory, 'live.sqlite');
    const native = new Database(appDb);
    const backup = createDatabaseBackup({ appDb, native, now: () => Date.UTC(2026, 0, 2), schedule });
    try {
        native.exec('CREATE TABLE records (value TEXT)');
        await backup.runOnce();
        expect(await backup.read()).toMatchObject({ value: { status: 'saved' } });
        await writeFile(join(directory, 'database-backups', 'backup-2026-01-02.sqlite'), 'damaged');
        await backup.runOnce();
        expect(await backup.read()).toMatchObject({ value: { status: 'failed', lastBackupDay: null } });
    } finally {
        await backup.stop();
        native.close();
        await rm(directory, { recursive: true, force: true });
    }
});

it('removes SQLite sidecars with expired daily copies after a restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'backup-retention-'));
    const appDb = join(directory, 'live.sqlite');
    const native = new Database(appDb);
    const copies = join(directory, 'database-backups');
    let now = Date.UTC(2026, 0, 1);
    const backup = createDatabaseBackup({ appDb, native, now: () => now, schedule });
    try {
        native.pragma('journal_mode = WAL');
        native.exec('CREATE TABLE records (value TEXT)');
        await mkdir(copies, { mode: 0o700 });
        const expired = 'backup-2026-01-01.sqlite';
        await native.backup(join(copies, expired));
        const sidecars = ['-journal', '-wal', '-shm'].map(suffix => expired + suffix);
        for (const name of sidecars) await writeFile(join(copies, name), 'expired');
        expect(await readdir(copies)).toEqual(expect.arrayContaining(sidecars));
        await backup.set({ enabled: true, keep: 1 });
        await backup.runOnce();
        now += 86_400_000;
        await backup.runOnce();
        expect(await readdir(copies)).toEqual(['backup-2026-01-02.sqlite']);
    } finally {
        await backup.stop();
        native.close();
        await rm(directory, { recursive: true, force: true });
    }
});

it('backs up current writes after the system date moves back', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'backup-clock-'));
    const appDb = join(directory, 'live.sqlite');
    const native = new Database(appDb);
    const copies = join(directory, 'database-backups');
    let now = Date.UTC(2026, 1, 1);
    const backup = createDatabaseBackup({ appDb, native, now: () => now, schedule });
    try {
        native.exec('CREATE TABLE records (value TEXT)');
        await backup.runOnce();
        now = Date.UTC(2026, 0, 1);
        native.exec("INSERT INTO records VALUES ('after correction')");
        await backup.runOnce();
        expect(await backup.read()).toMatchObject({ value: { status: 'saved', lastBackupDay: '2026-01-01' } });
        const restored = new Database(join(copies, 'backup-2026-01-01.sqlite'), { readonly: true });
        try { expect(restored.prepare('SELECT value FROM records').get()).toEqual({ value: 'after correction' }); }
        finally { restored.close(); }
    } finally {
        await backup.stop();
        native.close();
        await rm(directory, { recursive: true, force: true });
    }
});
