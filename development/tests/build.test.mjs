import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { sourceFiles, workspacePackages } from '../scripts/workspace.mjs';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn(() => ({ status: 1 })) }));
vi.mock('../scripts/workspace.mjs', () => ({ workspacePackages: vi.fn(), sourceFiles: vi.fn() }));
vi.mock('../scripts/source-digest.mjs', () => ({ sourceDigest: () => 'digest' }));
vi.mock(import('node:fs'), async (importOriginal) => {
 const fs = await importOriginal();
 const readFileSync = vi.fn((path, ...rest) => String(path).endsWith('emitted.js') ? 'export {};' : fs.readFileSync(path, ...rest));
 return { ...fs, readFileSync, writeFileSync: vi.fn() };
});

afterEach(() => {
 vi.restoreAllMocks();
 vi.unstubAllEnvs();
});

it.each([
 ['@open-marketing/studio', 'vite', undefined, '--max-old-space-size=4096'],
 ['@open-marketing/studio', 'vite', '--enable-source-maps --max-old-space-size=2048', '--enable-source-maps --max-old-space-size=2048 --max-old-space-size=4096'],
 ['@open-marketing/server', 'tsrs', '--enable-source-maps', '--enable-source-maps'],
])('for %s, passes the expected NODE_OPTIONS to %s with existing options %s', async (name, command, existing, expected) => {
 vi.resetModules();
 vi.mocked(spawnSync).mockClear();
 vi.mocked(workspacePackages).mockReturnValue([{ absolute: process.cwd(), name }]);
 vi.stubEnv('NODE_OPTIONS', existing);
 vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('Mock tool failed'); });

 await expect(import('../scripts/build.mjs')).rejects.toThrow('Mock tool failed');

 expect(spawnSync).toHaveBeenCalledExactlyOnceWith(command, expect.any(Array), expect.any(Object));
 const [, , options] = vi.mocked(spawnSync).mock.calls[0];
 expect((options?.env ?? process.env).NODE_OPTIONS).toBe(expected);
 expect(process.env.NODE_OPTIONS).toBe(existing);
});

it('writes a receipt naming the compiler that ran and the version it reports', async () => {
 vi.resetModules();
 const emitted = 'packages/sample/dist/emitted.js';
 const version = 'Version 9.9.9 (tsrs 8.8.8, microsoft/TypeScript@abc)';
 const listed = resolve(import.meta.dirname, '../..', emitted);
 vi.mocked(spawnSync).mockImplementation((command, args) => ({ status: 0, stdout: args[0] === '--version' ? `${version}\n` : `TSFILE: ${listed}\r\n` }));
 vi.mocked(workspacePackages).mockReturnValue([{ absolute: process.cwd(), name: '@open-marketing/server', path: 'packages/sample' }]);
 vi.mocked(sourceFiles).mockReturnValue([emitted]);
 vi.spyOn(process, 'versions', 'get').mockReturnValue({ ...process.versions, node: '24.2.0' });
 vi.spyOn(console, 'log').mockImplementation(() => {});

 await import('../scripts/build.mjs');

 const [, contents] = vi.mocked(writeFileSync).mock.calls[0];
 expect(JSON.parse(contents)).toMatchObject({ compiler: 'tsrs', compilerVersion: version });
});
