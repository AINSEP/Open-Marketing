import { spawnSync } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { workspacePackages } from '../scripts/workspace.mjs';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn(() => ({ status: 1 })) }));
vi.mock('../scripts/workspace.mjs', () => ({ workspacePackages: vi.fn() }));

afterEach(() => {
 vi.restoreAllMocks();
 vi.unstubAllEnvs();
});

it.each([
 ['@open-marketing/studio', 'vite', undefined, '--max-old-space-size=4096'],
 ['@open-marketing/studio', 'vite', '--enable-source-maps --max-old-space-size=2048', '--enable-source-maps --max-old-space-size=2048 --max-old-space-size=4096'],
 ['@open-marketing/server', 'tsc', '--enable-source-maps', '--enable-source-maps'],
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
