import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { recordedRevisionFilesystem } from '../src/composition/recorded-revisions.js';

const old = 'a'.repeat(64);
const current = 'b'.repeat(64);

async function listing(required: { folders: string[]; digests: ReadonlyMap<string, string>; path: string }) {
    const root = await fs.mkdtemp(join(tmpdir(), 'om-revisions-'));
    try {
        for (const folder of required.folders) await fs.mkdir(join(root, folder), { recursive: true });
        const view = recordedRevisionFilesystem({ filesystem: { ...fs }, workspaceRoot: root, digests: required.digests });
        const entries = await view.readdir(join(await fs.realpath(root), required.path), { withFileTypes: true });
        return entries.map(entry => entry.name).sort();
    } finally { await fs.rm(root, { recursive: true, force: true }); }
}

const folders = ['fixture/package/sha256/' + old, 'fixture/package/sha256/' + current];

it('lists only the recorded revision of a package', async () => {
    expect(await listing({ folders, digests: new Map([['fixture', current]]), path: 'fixture/package/sha256' })).toEqual([current]);
});

it.each([
    ['no record', new Map<string, string>()],
    ['a record whose revision is gone', new Map([['fixture', 'c'.repeat(64)]])],
    ['a record for another package', new Map([['other', current]])],
])('lists every revision with %s', async (_label, digests) => {
    expect(await listing({ folders, digests, path: 'fixture/package/sha256' })).toEqual([old, current]);
});

it('leaves a folder of the same name inside a package alone', async () => {
    const nested = 'fixture/package/sha256/' + current + '/package/sha256';
    expect(await listing({ folders: [nested + '/' + old, nested + '/' + current], digests: new Map([['fixture', current]]), path: nested }))
        .toEqual([old, current]);
});
