import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { privateModeHolds, readLocalFile } from '../src/composition/local-auth.js';

// Root: the Windows desktop server exited at boot because owner.json never reads as 0600 there.
it('accepts any mode on Windows and only exactly 0600 elsewhere', () => {
    expect(privateModeHolds({ mode: 0o100666, platform: 'win32' })).toBe(true);
    expect(privateModeHolds({ mode: 0o100600, platform: 'darwin' })).toBe(true);
    expect(privateModeHolds({ mode: 0o100644, platform: 'linux' })).toBe(false);
});

it('reads a private file whose mode Windows reports as 0666, and still refuses it on POSIX', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'om-local-auth-'));
    try {
        const path = join(dir, 'owner.json');
        await fs.writeFile(path, '{}', { mode: 0o644 });
        await fs.chmod(path, 0o644);
        const file = { fs, path, maxBytes: 64, private: true as const };
        expect((await readLocalFile(file, { platform: 'win32' })).toString('utf8')).toBe('{}');
        await expect(readLocalFile(file, { platform: 'linux' })).rejects.toThrow('must be 0600');
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
