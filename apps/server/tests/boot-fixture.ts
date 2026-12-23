import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import type { ClockPort, ObserverEvent } from '@open-marketing/contracts';
import type Database from 'better-sqlite3';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, join } from 'node:path';
import { bootServer, type BootedServer, type ServerBootIo } from '../src/composition/index.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { removeStateRoot } from './state-root.js';

/** Real native SQLite/HTTP/filesystem, owned temporary assets/state, deterministic injected time. */
export async function createFixture(_required: Record<string, never>) {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-i1-'));
    const stateRoot = join(directory, 'state');
    const studioRoot = join(directory, 'studio');
    await fs.mkdir(studioRoot);
    await fs.mkdir(join(studioRoot, 'assets'));
    await fs.writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>OM fixture studio</title>');
    await fs.writeFile(join(studioRoot, 'assets', 'app.js'), 'console.log("fixture")');
    let now = 1000;
    const clock: ClockPort = { now: () => now };
    /** Connections to the app database, in boot order. */
    const handles: Database.Database[] = [];
    /** Every other database a boot opens (timing records, schedules). */
    const sidecars: Database.Database[] = [];
    const servers: BootedServer[] = [];
    const ready: string[] = [];
    const events: ObserverEvent[] = [];
    const observer = { observe: (event: ObserverEvent) => { events.push(event); } };
    const ids = { next: () => randomUUID() };
    const nativeIo = createNodeBootIo({ projectRoot: fileURLToPath(new URL('../../../', import.meta.url)), studioRoot,
        ready: value => { ready.push('OM_READY ' + JSON.stringify(value)); } });
    const io: ServerBootIo = { ...nativeIo, openSqlite(input) { const native = nativeIo.openSqlite(input);
        (basename(input.path) === 'om.sqlite' ? handles : sidecars).push(native); return native; } };
    return { directory, stateRoot, studioRoot, handles, sidecars, ready, events, ids, clock, observer, io,
        advance({ milliseconds }: { milliseconds: number }) { now += milliseconds; },
        async start(input: { env?: Record<string, string | undefined>; io?: Partial<ServerBootIo>; tracker?: Tracker }) {
            const result = await bootServer({ env: { OM_STATE_ROOT: stateRoot, ...input.env }, io: { ...io, ...input.io }, clock, ids, observer }, { tracker: input.tracker });
            if (result.ok) servers.push(result.value);
            return result;
        },
        async close() {
            for (const server of servers) await server.stop({});
            for (const handle of [...handles, ...sidecars]) if (handle.open) handle.close();
            await removeStateRoot({ path: directory });
        },
    };
}
