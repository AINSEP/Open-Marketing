import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { checkStorageSpace } from '@jini-ai/core/primitives/errors';
import { listMigrationCopies, quickCheckSqliteCopy, selectDatabaseCopiesToPrune } from '@jini-ai/db/sqlite';
import { createRetentionRunner } from '@jini-ai/platform/retention';
import { databaseBackupSettingsSchema, type DatabaseBackupSettings, type DatabaseBackupView } from '@open-marketing/contracts';
import { localFailure } from './local-auth.js';
import { intervalScheduler, storagePreference, type Schedule } from './storage-preference.js';

const hour = 60 * 60 * 1000;
const defaults = { enabled: true, keep: 3 };
const noRemoval = { removed: 0, freedBytes: 0 };
const copyName = /^backup-(\d{4}-\d{2}-\d{2})\.sqlite$/;

function copyTimestamp({ name, now }: { name: string; now: number }): number | null {
    const stamp = copyName.exec(name)?.[1];
    const ms = Date.parse(stamp ?? '');
    // After a clock correction, leave future copies untouched until their UTC day.
    return ms <= now && utcDay({ now: ms }) === stamp ? ms : null;
}

function utcDay({ now }: { now: number }): string {
    return new Date(now).toISOString().slice(0, 10);
}

type BackupInput = {
    appDb: string; native: Pick<Database.Database, 'backup' | 'pragma'>; now(): number;
    schedule: Schedule;
    checkSpace?: (input: { requiredBytes: number; probe(): Promise<import("node:fs").StatsFs> }) => Promise<{ ok: boolean }>;
};

export function createDatabaseBackup(required: BackupInput) {
    const root = dirname(required.appDb);
    const opsDir = join(root, 'database-backups');
    const preference = storagePreference({ fs, filePath: join(root, 'database-backup.json'),
        schema: databaseBackupSettingsSchema, defaults });
    const state: Pick<DatabaseBackupView, 'status' | 'lastBackupDay'> = { status: 'waiting', lastBackupDay: null };

    let verifiedCopy: string | undefined;
    const runner = createRetentionRunner({ clock: { now: required.now }, scheduler: intervalScheduler({ schedule: required.schedule }),
        reportError: () => { state.status = 'failed'; },
        policies: [{ id: 'database-backup', kind: 'old-copy', measure: async () => ({ bytes: null }),
            sweep: ({ now }) => preference.exclusive({ run: async () => {
                const settings = await preference.read();
                if (!settings.enabled) return noRemoval;
                const result = await backUp({ ...required, opsDir, now, keep: settings.keep, verifiedCopy });
                verifiedCopy = 'stamp' in result ? result.stamp : undefined;
                Object.assign(state, result.view);
                return result.sweep;
            } }),
        }],
    }, { intervalMs: hour, scheduledDryRun: false });

    async function read() {
        try { return { ok: true as const, value: { ...await preference.read(), ...state } }; }
        catch { return localFailure<never>({ message: 'Backup setting could not be read' }); }
    }

    async function set(settings: DatabaseBackupSettings, options?: { preserveRetention: true }) {
        const result = await preference.write({ value: settings }, options && {
            permits: ({ previous, next }) => !backupRetentionDrops({ previous, next }),
        });
        return result.ok ? read() : result;
    }

    return { read, set, start: runner.start, stop: runner.stop, runOnce: () => runner.runOnce({ dryRun: false }) };
}

export function backupRetentionDrops({ previous, next }: { previous: DatabaseBackupSettings; next: DatabaseBackupSettings }): boolean {
    return next.enabled && (!previous.enabled || next.keep < previous.keep);
}

export type DatabaseBackup = Pick<ReturnType<typeof createDatabaseBackup>, 'read' | 'set'>;

async function backUp(required: Omit<BackupInput, "now"> & { opsDir: string; now: number; verifiedCopy?: string; keep: number }) {
    const { opsDir, now, keep } = required;
    await fs.mkdir(opsDir, { recursive: true, mode: 0o700 });
    const directory = await fs.lstat(opsDir);
    if (!directory.isDirectory() || (process.platform !== 'win32' && (directory.mode & 0o077) !== 0))
        throw new Error('Backup directory must be private');
    const list = () => listMigrationCopies({ opsDir, fs, recognizeTimestamp: name => copyTimestamp({ name, now }) });
    const copies = await list();
    const last = copies[0];
    const day = utcDay({ now });
    const path = join(opsDir, 'backup-' + day + '.sqlite');
    if (last && last.createdAt === Date.parse(day)) {
        // Verify existing files on first use and before pruning. Avoid rereading the database every hour.
        return retainCopies({ copies, keep, verifiedCopy: required.verifiedCopy });
    }
    const status = await publishCopy({ ...required, path });
    if (status !== 'saved') return { view: { status, lastBackupDay: last ? utcDay({ now: last.createdAt }) : null }, sweep: noRemoval };
    return retainCopies({ copies: await list(), keep, published: path });
}

async function retainCopies({ copies, keep, verifiedCopy, published }: {
    copies: Awaited<ReturnType<typeof listMigrationCopies>>; keep: number; verifiedCopy?: string; published?: string;
}) {
    const latest = copies[0];
    const failed = { view: { status: 'failed' as const, lastBackupDay: null }, sweep: noRemoval };
    if (!latest) return failed;
    const { filePath } = latest;
    const stat = await fs.stat(filePath, { bigint: true });
    const stamp = [filePath, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    const verify = published !== filePath && (copies.length > keep || verifiedCopy !== stamp);
    if (verify && !await verifyCopy({ path: filePath })) return failed;
    const excess = selectDatabaseCopiesToPrune({ copies, verifiedNewest: latest.filePath }, { keep });
    for (const { filePath } of excess) await removeCopy({ path: filePath });
    return { stamp, view: { status: 'saved' as const, lastBackupDay: utcDay({ now: latest.createdAt }) },
        sweep: { removed: excess.length, freedBytes: null } };
}

async function verifyCopy({ path }: { path: string }) {
    // SQLite accepts an empty file as a new database, but it cannot restore the application schema.
    if ((await fs.stat(path)).size === 0) return false;
    return quickCheckSqliteCopy({ path, open: (file, options) => new Database(file, options) });
}

async function publishCopy(required: Omit<BackupInput, "now"> & { opsDir: string; path: string }): Promise<'saved' | 'low-space'> {
    const { native, path, opsDir, checkSpace = checkStorageSpace } = required;
    const staged = join(opsDir, '.backup-pending');
    // Reclaim interrupted staging before measuring free space, while the backup lock excludes another writer.
    await removeCopy({ path: staged });
    const bytes = Number(native.pragma('page_count', { simple: true })) * Number(native.pragma('page_size', { simple: true }));
    // The live file can lag its WAL. Page count includes committed WAL pages that the online copy will contain.
    const requiredBytes = Math.ceil(bytes * 1.2) + 50 * 1024 * 1024;
    const available = await checkSpace({ requiredBytes, probe: () => fs.statfs(opsDir) });
    if (!available.ok) return 'low-space';
    try {
        await (await fs.open(staged, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600)).close();
        await native.backup(staged);
        if (!await verifyCopy({ path: staged })) throw new Error('Backup copy verification failed');
        const file = await fs.open(staged, 'r+');
        try { await file.sync(); } finally { await file.close(); }
        await fs.rename(staged, path);
        return 'saved';
    } catch (error) {
        if (['ENOSPC', 'SQLITE_FULL'].includes((error as NodeJS.ErrnoException).code ?? '')) return 'low-space';
        throw error;
    } finally { await removeCopy({ path: staged }); }
}

async function removeCopy({ path }: { path: string }): Promise<void> {
    await fs.rm(path, { force: true });
    await Promise.all(['-journal', '-wal', '-shm'].map(suffix => fs.rm(path + suffix, { force: true })));
}
