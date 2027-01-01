import { globSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, posix, relative, sep } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { createFixture } from './boot-fixture.js';

const portable = ({ path }: { path: string }) => path.split(sep).join('/');

function sourcePages({ projectRoot }: { projectRoot: string }) {
    const cwd = join(projectRoot, 'content/agent-plugins');
    const registry = createRequire(import.meta.url);
    const expected = new Set<string>();
    for (const manifest of globSync('*/{plugin,package-source}.json', { cwd })) {
        const id = dirname(manifest);
        const source = join(cwd, manifest);
        const root = basename(source) === 'plugin.json' ? dirname(source)
            : dirname(registry.resolve(JSON.parse(readFileSync(source, 'utf8')).registryPackage));
        for (const file of globSync('**/*.html', { cwd: root })) {
            if (readFileSync(join(root, file), 'utf8').includes('data-assets=')) expected.add(id + '/' + portable({ path: file }));
        }
    }
    return expected;
}

/** One script's relative imports, so a page's transitive assets are checked too. */
function relativeImports({ root, file }: { root: string; file: string }) {
    const imports = ts.preProcessFile(readFileSync(join(root, file), 'utf8'), true, true).importedFiles;
    return imports.filter(({ fileName }) => fileName.startsWith('.'))
        .map(({ fileName }) => posix.join(posix.dirname(file), fileName));
}

function checkAssets({ root, html }: { root: string; html: string }) {
    const files = new Set(globSync('**/*', { cwd: root, withFileTypes: true })
        .filter(entry => entry.isFile()).map(entry => portable({ path: relative(root, join(entry.parentPath, entry.name)) })));
    const pending = new Set<string>();
    for (const match of html.matchAll(/\bdata-assets\s*=\s*["']([^"']+)["']/g)) {
        for (const asset of match[1].trim().split(/\s+/)) pending.add(asset);
    }
    for (const file of pending) {
        expect.soft(files.has(file), file).toBe(true);
        if (!files.has(file) || !/\.m?js$/.test(file)) continue;
        for (const asset of relativeImports({ root, file })) pending.add(asset);
    }
}

/** Check each asset-declaring page of one installed plugin and record which pages were seen. */
function checkPluginPages({ root, missing, checked }: { root: string; missing: Set<string>; checked: Set<string> }) {
    const { name } = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
    for (const page of globSync('**/*.html', { cwd: root })) {
        const html = readFileSync(join(root, page), 'utf8');
        if (!html.includes('data-assets')) continue;
        checked.add(portable({ path: page }));
        missing.delete(name + '/' + portable({ path: page }));
        checkAssets({ root, html });
    }
}

it('installs every bundled page asset and its transitive relative imports', async () => {
    const fixture = await createFixture({});
    try {
        expect(await fixture.start({})).toMatchObject({ ok: true });
        const manifests = globSync('addons/**/plugin.json', { cwd: fixture.stateRoot });
        const missing = sourcePages(fixture.io);
        const checked = new Set<string>();
        for (const manifest of manifests) {
            checkPluginPages({ root: dirname(join(fixture.stateRoot, manifest)), missing, checked });
        }
        expect([...missing]).toEqual([]);
        expect([...checked]).toContain('ui/calendar.html');
    } finally {
        await fixture.close();
    }
});
