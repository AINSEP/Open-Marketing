/** A turn sent just before a machine crash vanished: the databases only synced at checkpoints. */
import { rename, stat, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { bundledScheduler } from '../src/composition/serve.js';
import { createFixture } from './boot-fixture.js';

/** SQLite's `PRAGMA synchronous` value that syncs the WAL on every commit. */
const full = 2;

it('syncs every commit of the owner\'s databases, so a machine crash cannot drop saved work', async () => {
    const f = await createFixture({});
    try {
        const routines = await bundledScheduler({ projectRoot: fileURLToPath(new URL('../../..', import.meta.url)) });
        const booted = await f.start({ io: { routines } });
        if (!booted.ok) throw new Error(booted.error.message);
        const owned = [...f.handles, ...f.sidecars.filter(handle => basename(handle.name) === 'routines.sqlite')]
            .filter(handle => handle.open);
        expect(owned.map(handle => basename(handle.name))).toEqual(expect.arrayContaining(['om.sqlite', 'routines.sqlite']));
        for (const handle of owned) expect(handle.pragma('synchronous', { simple: true })).toBe(full);
    } finally { await f.close(); }
});

it('starts fresh, then refuses to replace a missing saved database before chart seeding', async () => {
    const f = await createFixture({});
    try {
        const first = await f.start({});
        if (!first.ok) throw new Error(first.error.message);
        await first.value.stop({});
        const path = join(f.stateRoot, 'om.sqlite');
        const saved = join(f.directory, 'saved.sqlite');
        await rename(path, saved);
        const before = await readdir(f.stateRoot);
        const size = (await stat(saved)).size;
        expect(size).toBeGreaterThan(0);
        const restart = await f.start({});
        expect.soft(restart).toMatchObject({ ok: false, error: { message: expect.stringMatching(/saved.*om\.sqlite.*missing/i) } });
        expect.soft(f.handles).toHaveLength(1);
        expect.soft(await readdir(f.stateRoot)).toEqual(before);
        expect((await stat(saved)).size).toBe(size);
    } finally { await f.close(); }
});
