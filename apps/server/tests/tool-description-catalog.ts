import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootServer } from '../src/composition/index.js';
import { type SurfaceCommand } from '../src/composition/om-command-surface.js';
import { createNodeBootIo } from '../src/composition/serve.js';

// Use the same boot evidence and command surface as om-tool-ranking.test.ts.
export async function withBootCatalog(required: {
    run(input: { commands: readonly SurfaceCommand[] }): Promise<void> | void;
}) {
    const root = await mkdtemp(join(tmpdir(), 'om-command-description-'));
    const studioRoot = join(root, 'studio');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    await mkdir(studioRoot);
    await writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>Ranking test</title>');
    const native = createNodeBootIo({ projectRoot, studioRoot, ready() {} });
    let commands: readonly SurfaceCommand[] = [];
    const running = await bootServer({
        io: { ...native, async catalogEvidence(evidence) { commands = evidence.commands; } },
        env: { OM_STATE_ROOT: join(root, 'state') },
        clock: { now: () => 1000 }, ids: { next: () => randomUUID() }, observer: { observe() {} },
    });
    try {
        if (!running.ok) throw new Error(running.error.message);
        await required.run({ commands });
    } finally {
        if (running.ok) await running.value.stop({});
        // Jini seals plugin snapshot directories. Make their contents removable before cleanup.
        const entries = await readdir(root, { recursive: true, withFileTypes: true });
        await Promise.all(entries.filter(entry => entry.isDirectory()).map(entry =>
            chmod(join(entry.parentPath, entry.name), 0o700)));
        await rm(root, { recursive: true, force: true });
    }
}
