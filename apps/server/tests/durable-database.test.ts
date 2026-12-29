/** A turn sent just before a machine crash vanished: the databases only synced at checkpoints. */
import { basename } from 'node:path';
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
