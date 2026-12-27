/** Jini's published Recharts plugin, and a stand-in for the 0.1.0 copy OM shipped before using it. */
import { cp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const catalogPath = createRequire(import.meta.url).resolve('@jini-ai/provider-plugins/catalog');
const entry = (JSON.parse(await readFile(catalogPath, 'utf8')) as { id: string; version: string; path: string }[])
    .find(entry => entry.id === 'charts-recharts')!;
export const jiniRecharts = { version: entry.version, dir: join(dirname(catalogPath), entry.path) };

/** Writes `content/plugins/charts-recharts/0.1.0` under a project root; returns that directory. */
export async function writeLegacyRecharts({ root }: { root: string }): Promise<string> {
    const dir = join(root, 'content/plugins/charts-recharts/0.1.0');
    await cp(jiniRecharts.dir, dir, { recursive: true });
    const manifest = JSON.parse(await readFile(join(dir, 'jini.plugin.json'), 'utf8')) as Record<string, unknown>;
    // The shipped copy named OM as its publisher; Jini refuses to change a declared publisher on upgrade.
    await writeFile(join(dir, 'jini.plugin.json'), JSON.stringify({ ...manifest, version: '0.1.0', description: 'Draws charts with Recharts.',
        extensions: { 'io.github.ainsep.openmarketing': { id: 'openmarketing/charts-recharts' } } }));
    return dir;
}
