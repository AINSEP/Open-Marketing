import { databaseBackupPath, diagnosticRetentionPath } from '@open-marketing/contracts';
import { createDatabaseBackup } from '../src/composition/database-backup.js';
import { createFixture } from './boot-fixture.js';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { withFileLock, withOwnedTempRoot } from '@jini-ai/platform/fs';
import * as fs from 'node:fs/promises';
import { agentScratchPrefix, agentScratchRoot } from '../src/composition/diagnostic-files.js';
import { createDiagnosticRetention } from '../src/composition/diagnostic-retention.js';
import { traceRetentionLimits } from '../src/composition/sqlite-trace.js';

const day = 24 * 60 * 60 * 1000;
const now = Date.UTC(2026, 2, 15);

async function agedFile({ path, age }: { path: string; age: number }): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, 'fixture');
    await utimes(path, new Date(now), new Date(now - age * day));
}

it('cleans only aged, owned diagnostics and preserves all other data and active scratch', async () => {
    const stateRoot = await mkdtemp(join(tmpdir(), 'diagnostic-retention-'));
    const logs = join(stateRoot, 'logs');
    const crashDumps = join(stateRoot, 'dumps');
    const cache = join(stateRoot, 'profile', 'Cache');
    const parent = await agentScratchRoot({ stateRoot });
    await mkdir(parent, { mode: 0o700 });
    const abandoned = join(parent, agentScratchPrefix + randomUUID());
    const retention = await createDiagnosticRetention({ stateRoot, now: () => now, schedule: () => () => {}, desktop: { logs, crashDumps, cacheRoots: [cache] } });
    try {
        await Promise.all([
            agedFile({ path: join(logs, 'app.2.log'), age: 61 }),
            agedFile({ path: join(logs, 'server.1.log'), age: 59 }),
            agedFile({ path: join(crashDumps, 'reports', 'old.dmp'), age: 61 }),
            agedFile({ path: join(cache, 'Cache_Data', 'stale-entry'), age: 61 }),
            agedFile({ path: join(cache, 'Cache_Data', 'fresh-entry'), age: 59 }),
            agedFile({ path: join(stateRoot, 'profile', 'Cookies'), age: 100 }),
            agedFile({ path: join(stateRoot, 'records.sqlite'), age: 100 }),
            agedFile({ path: join(stateRoot, 'credentials.key'), age: 100 }),
            agedFile({ path: join(stateRoot, 'server-crash.json'), age: 61 }),
            agedFile({ path: join(stateRoot, 'agent-crash.json'), age: 61 }),
            agedFile({ path: join(abandoned, 'temp'), age: 61 }),
        ]);
        await writeFile(abandoned + '.owner', JSON.stringify({ version: 1, prefix: agentScratchPrefix }));
        await utimes(abandoned, new Date(now), new Date(now - 61 * day));
        await symlink(join(stateRoot, 'records.sqlite'), join(logs, 'app.1.log'));
        await withOwnedTempRoot({ parent, prefix: agentScratchPrefix, id: randomUUID, fs, lock: withFileLock,
            async work({ root }) {
                await utimes(root, new Date(now), new Date(now - 61 * day));
                await retention.runOnce();
                expect(await readdir(parent)).toEqual(expect.arrayContaining([root.slice(parent.length + 1)]));
                expect(await readdir(parent)).not.toContain(abandoned.slice(parent.length + 1));
            },
        });
        await retention.prepareCache();
        expect((await readdir(logs)).sort()).toEqual(['app.1.log', 'server.1.log']);
        expect(await readdir(join(crashDumps, 'reports'))).toEqual([]);
        expect(await readdir(join(cache, 'Cache_Data'))).toEqual(['fresh-entry']);
        expect(await readdir(join(stateRoot, 'profile'))).toContain('Cookies');
        expect(await readdir(stateRoot)).toEqual(expect.arrayContaining(['credentials.key', 'records.sqlite']));
        expect(await readdir(stateRoot)).not.toContain('server-crash.json');
        expect(await readdir(stateRoot)).not.toContain('agent-crash.json');
        expect(traceRetentionLimits({ capture: 'metadata', traceMaxAgeMs: retention.traceMaxAgeMs })).toEqual({ maxAgeMs: 30 * day, maxBytes: 250 * 1024 * 1024 });

        expect(await retention.set({ settings: { enabled: false, days: 30 } })).toMatchObject({ value: { traceRestartRequired: true } });
        await retention.runOnce();
        expect(await readdir(logs)).toContain('server.1.log');
        const restarted = await createDiagnosticRetention({ stateRoot, now: () => now, schedule: () => () => {} });
        try {
            expect(traceRetentionLimits({ capture: 'metadata', traceMaxAgeMs: restarted.traceMaxAgeMs })).toEqual({});
            expect(await restarted.read()).toMatchObject({ value: { enabled: false, days: 30, traceRestartRequired: false } });
        } finally { await restarted.stop(); }
        expect(await retention.set({ settings: { enabled: true, days: 30 } })).toMatchObject({ ok: true });
        await retention.runOnce();
        expect(await readdir(logs)).toEqual(['app.1.log']);
    } finally { await retention.stop(); await rm(stateRoot, { recursive: true, force: true }); await rm(parent, { recursive: true, force: true }); }
});

it('requires a signed-in owner to write either storage policy over HTTP, even with open local access', async () => {
    const fixture = await createFixture({});
    try {
        const boot = await fixture.start({ io: { databaseBackup: createDatabaseBackup, diagnosticRetention: createDiagnosticRetention } });
        if (!boot.ok) throw new Error(boot.error.message);
        const origin = new URL(boot.value.studioUrl).origin;
        const bootstrap = await fetch(boot.value.studioUrl, { redirect: 'manual' });
        const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0];
        if (!cookie) throw new Error('Missing owner session');
        for (const [path, body] of [
            [databaseBackupPath, { enabled: false, keep: 2 }],
            [diagnosticRetentionPath, { enabled: false, days: 45 }],
        ] as const) {
            const url = origin + path;
            const write = { method: 'POST', body: JSON.stringify(body) };
            const json = { 'content-type': 'application/json', origin };
            expect((await fetch(url, { ...write, headers: json })).status).toBe(401);
            const accepted = await fetch(url, { ...write, headers: { ...json, cookie } });
            expect(accepted.status).toBe(200);
            const saved = await accepted.json();
            expect(saved).toMatchObject({ ok: true, value: body });
            if (path === diagnosticRetentionPath) expect(saved).toMatchObject({ value: { recordStorage: {
                databaseBytes: expect.any(Number), tables: expect.arrayContaining([
                    expect.objectContaining({ name: 'audit_entry', bytes: expect.any(Number) }),
                    expect.objectContaining({ name: 'om_chat_turn_events', bytes: expect.any(Number) }),
                ]),
            } } });
        }
    } finally { await fixture.close(); }
}, 30_000);

it('bounds metadata traces alone and preserves shorter configured retention', () => {
 expect(traceRetentionLimits({ capture: 'metadata' })).toEqual({ maxAgeMs: 30 * day, maxBytes: 250 * 1024 * 1024 });
 expect(traceRetentionLimits({ capture: 'metadata', traceMaxAgeMs: 7 * day })).toMatchObject({ maxAgeMs: 7 * day });
});
