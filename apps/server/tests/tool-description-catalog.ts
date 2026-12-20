import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootServer } from '../src/composition/index.js';
import type { SurfaceCommand } from '../src/composition/om-command-surface.js';
import { createNodeBootIo } from '../src/composition/serve.js';

export async function withToolDescriptionCatalog({ check }: {
    check(input: { commands: readonly SurfaceCommand[] }): Promise<void> | void;
}): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), 'om-tool-descriptions-'));
    try {
        const studioRoot = join(root, 'studio');
        const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
        await mkdir(studioRoot);
        await writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>Tool description tests</title>');
        const native = createNodeBootIo({ projectRoot, studioRoot, ready() {} });
        let commands: readonly SurfaceCommand[] = [];
        const running = await bootServer({
            io: { ...native, async catalogEvidence(evidence) { commands = evidence.commands; } },
            env: { OM_STATE_ROOT: join(root, 'state') },
            clock: { now: () => 1000 }, ids: { next: () => randomUUID() }, observer: { observe() {} },
        });
        if (!running.ok) throw new Error(running.error.message);
        try {
            if (commands.length === 0) throw new Error('The boot catalog contained no commands');
            await check({ commands });
        } finally {
            await running.value.stop({});
        }
    } finally {
        // Jini seals the plugin snapshot directories.
        const entries = await readdir(root, { recursive: true, withFileTypes: true });
        await Promise.all(entries.filter(entry => entry.isDirectory()).map(entry =>
            chmod(join(entry.parentPath, entry.name), 0o700)));
        await rm(root, { recursive: true, force: true });
    }
}
