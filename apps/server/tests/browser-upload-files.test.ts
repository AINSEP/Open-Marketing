import { createHash } from 'node:crypto';
import { access, mkdtemp, stat, truncate, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { expect, it } from 'vitest';
import { createCatalogMediaFiles } from '../src/composition/catalog-media-files.js';

it('stages a video larger than the still-image limit by path and releases the private copy', async () => {
    const root = await mkdtemp(join(tmpdir(), 'om-upload-'));
    try {
        const storageKey = 'video';
        const source = join(root, storageKey);
        await writeFile(source, '');
        const chunk = Buffer.alloc(1024 * 1024);
        const size = 24 * chunk.length;
        await truncate(source, size);
        const hash = createHash('sha256');
        for (let offset = 0; offset < size; offset += chunk.length) hash.update(chunk);
        const sha256 = hash.digest('hex');
        const result = await createCatalogMediaFiles({ root }).stageBrowserUpload({ storageKey, sha256,
            filename: 'video.mp4', uploadRoot: join(root, 'copies') });
        if (!result.ok) throw new Error(result.error.message);
        const { path, release } = result.value;
        expect(isAbsolute(path)).toBe(true);
        expect(path.endsWith('video.mp4')).toBe(true);
        expect((await stat(path)).size).toBe(size);
        await release({});
        await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' });
        expect((await stat(source)).size).toBe(size);
    } finally { await rm(root, { recursive: true, force: true }); }
});
