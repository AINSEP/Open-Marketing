import { sweepOwnedTempRoots, withFileLock } from '@jini-ai/platform/fs';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

export type DesktopDiagnosticPaths = {
    logs?: string;
    crashDumps?: string;
    cacheRoots: readonly string[];
};

const logName = /^(?:app|server)(?:\.[1-3])?\.log$/;
const dumpName = /\.dmp$/i;
export const agentScratchPrefix = 'work-';

export async function agentScratchRoot({ stateRoot }: { stateRoot: string }): Promise<string> {
    const namespace = createHash('sha256').update(stateRoot).digest('hex').slice(0, 32);
    return join(await fs.realpath(tmpdir()), 'workspace-scratch-' + namespace);
}

export async function verifyScratchRoot({ parent }: { parent: string }): Promise<boolean> {
    const stat = await ifPresent({ read: () => fs.lstat(parent) });
    const uid = process.getuid?.();
    return !!stat?.isDirectory() && (uid === undefined || (stat.uid === uid && (stat.mode & 0o077) === 0));
}

type FileTarget = { directory: string; accept: RegExp; before: number; depth?: number; signal?: AbortSignal };

/** Walk only explicit artifact directories. Never follow a redirected ancestor or directory entry. */
export async function removeOldFiles({ directory, accept, before, depth = 0, signal }: FileTarget): Promise<number> {
    const entries = await openOwnedDirectory({ directory });
    if (!entries) return 0;
    let removed = 0;
    for await (const entry of entries) {
        if (signal?.aborted) break;
        const path = join(directory, entry.name);
        if (entry.isDirectory() && depth > 0) removed += await removeOldFiles({ directory: path, accept, before, depth: depth - 1, signal });
        if (entry.isFile() && accept.test(entry.name)) removed += await removeOldFile({ path, before });
    }
    return removed;
}

async function removeOldFile({ path, before }: { path: string; before: number }): Promise<number> {
    const stat = await ifPresent({ read: () => fs.lstat(path) });
    if (!stat?.isFile() || stat.mtimeMs > before) return 0;
    return (await ifPresent({ read: async () => { await fs.unlink(path); return 1; } })) ?? 0;
}

async function openOwnedDirectory({ directory }: { directory: string }) {
    const actual = await ifPresent({ read: () => fs.realpath(directory) });
    if (!actual || relative(directory, actual) !== '') return;
    return ifPresent({ read: () => fs.opendir(directory) });
}

async function ifPresent<T>({ read }: { read(): Promise<T> }): Promise<T | undefined> {
    try { return await read(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export async function pruneLogs({ logs, before }: { logs?: string; before: number }): Promise<number> {
    return logs ? removeOldFiles({ directory: logs, accept: logName, before }) : 0;
}

export async function pruneDumps({ stateRoot, crashDumps, before }: { stateRoot: string; crashDumps?: string; before: number }): Promise<number> {
    const keptRecord = await removeOldFiles({ directory: stateRoot, accept: /^(?:agent|server)-crash\.json$/, before });
    if (!crashDumps) return keptRecord;
    return keptRecord + await removeOldFiles({ directory: crashDumps, accept: dumpName, before, depth: 3 });
}

export async function pruneCaches({ cacheRoots, before }: { cacheRoots: readonly string[]; before: number }): Promise<number> {
    let removed = 0;
    const signal = AbortSignal.timeout(2000);
    for (const directory of cacheRoots) removed += await removeOldFiles({ directory, accept: /./, before, depth: 4, signal });
    return removed;
}

export async function pruneScratch({ stateRoot, before, now }: { stateRoot: string; before: number; now: number }): Promise<number> {
    const parent = await agentScratchRoot({ stateRoot });
    if (!await verifyScratchRoot({ parent })) return 0;
    const report = await sweepOwnedTempRoots({ roots: [{ parent, prefix: agentScratchPrefix }], fs,
        lock: withFileLock, clock: { nowMs: () => now }, signal: new AbortController().signal },
    { olderThanMs: now - before });
    return report.entries.filter(entry => entry.outcome === 'removed').length;
}
