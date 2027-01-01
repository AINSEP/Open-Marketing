import { globSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { createFixture } from './boot-fixture.js';

function checkAssets(root: string, html: string) {
    const files = new Set(globSync('**/*', { cwd: root, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => relative(root, join(entry.parentPath, entry.name))));
    const pending = new Set<string>();
    for (const match of html.matchAll(/\bdata-assets\s*=\s*["']([^"']+)["']/g)) {
        for (const asset of match[1].trim().split(/\s+/)) pending.add(asset);
    }
    for (const file of pending) {
        expect.soft(files.has(file), file).toBe(true);
        if (!files.has(file) || !/\.m?js$/.test(file)) continue;
        const path = join(root, file);
        const imports = ts.preProcessFile(readFileSync(path, 'utf8'), true, true).importedFiles;
        for (const { fileName } of imports) {
            if (fileName.startsWith('.')) pending.add(relative(root, resolve(dirname(path), fileName)));
        }
    }
}

it('installs every bundled page asset and its transitive relative imports', async () => {
    const fixture = await createFixture({});
    try {
        expect(await fixture.start({})).toMatchObject({ ok: true });
        const manifests = globSync('addons/**/plugin.json', { cwd: fixture.stateRoot });
        const checked = new Set<string>();
        for (const manifest of manifests) {
            const root = dirname(join(fixture.stateRoot, manifest));
            for (const page of globSync('**/*.html', { cwd: root })) {
                const html = readFileSync(join(root, page), 'utf8');
                if (!html.includes('data-assets')) continue;
                checked.add(page);
                checkAssets(root, html);
            }
        }
        expect([...checked]).toContain('ui/calendar.html');
    } finally {
        await fixture.close();
    }
});
