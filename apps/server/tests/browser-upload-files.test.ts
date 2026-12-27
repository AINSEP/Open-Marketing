import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createNodeGuardedReaderFilesystem } from '@jini-ai/platform/fs/guarded-reader';
import { expect, it, vi } from 'vitest';
import { createCatalogMediaFiles } from '../src/composition/catalog-media-files.js';

vi.mock(import('@jini-ai/platform/fs/guarded-reader'), { spy: true });

it('keeps media services available when the filesystem lacks guarded descriptor flags', async () => {
    const root = await mkdtemp(join(tmpdir(), 'om-upload-'));
    try {
        const filesystem = createNodeGuardedReaderFilesystem({});
        vi.mocked(createNodeGuardedReaderFilesystem).mockReturnValueOnce({
            ...filesystem, constants: { ...constants, O_NOFOLLOW: 0, O_NONBLOCK: 0 },
        });
        const media = createCatalogMediaFiles({ root });
        const uploadRoot = join(root, 'copies');
        const result = await media.stageBrowserUpload({ storageKey: 'video', sha256: 'a'.repeat(64), filename: 'video.mp4', uploadRoot });
        expect(result).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        await expect(access(uploadRoot)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(root, { recursive: true, force: true }); }
});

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

it('sweeps stale file-* folders on upload while preserving fresh, unrelated and symlinked entries', async () => {
    const root = await mkdtemp(join(tmpdir(), 'om-upload-'));
    try {
        const storageKey = 'clip';
        const content = Buffer.from('video-bytes');
        await writeFile(join(root, storageKey), content);
        const sha256 = createHash('sha256').update(content).digest('hex');
        const uploadRoot = join(root, 'copies');
        await mkdir(uploadRoot, { recursive: true });
        const oldTime = new Date(Date.now() - 25 * 60 * 60 * 1000);
        const staleDir = join(uploadRoot, 'file-stale');
        const freshDir = join(uploadRoot, 'file-fresh');
        const otherDir = join(uploadRoot, 'keep-old');
        const staleFile = join(uploadRoot, 'file-plain');
        const outsideDir = join(root, 'outside-old');
        const symlinkPath = join(uploadRoot, 'file-link');
        await mkdir(staleDir);
        await writeFile(join(staleDir, 'old.mp4'), 'old');
        await utimes(staleDir, oldTime, oldTime);
        await mkdir(freshDir);
        await writeFile(join(freshDir, 'fresh.mp4'), 'fresh');
        await mkdir(otherDir);
        await utimes(otherDir, oldTime, oldTime);
        await writeFile(staleFile, 'x');
        await utimes(staleFile, oldTime, oldTime);
        await mkdir(outsideDir);
        await utimes(outsideDir, oldTime, oldTime);
        await symlink(outsideDir, symlinkPath);
        const result = await createCatalogMediaFiles({ root }).stageBrowserUpload({ storageKey, sha256,
            filename: 'clip.mp4', uploadRoot });
        if (!result.ok) throw new Error(result.error.message);
        await expect(access(staleDir)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(access(freshDir)).resolves.toBeUndefined();
        await expect(access(otherDir)).resolves.toBeUndefined();
        await expect(access(staleFile)).resolves.toBeUndefined();
        expect((await lstat(symlinkPath)).isSymbolicLink()).toBe(true);
        await expect(access(outsideDir)).resolves.toBeUndefined();
        await expect(access(result.value.path)).resolves.toBeUndefined();
    } finally { await rm(root, { recursive: true, force: true }); }
});
