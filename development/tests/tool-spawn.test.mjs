import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { spawnFailure, toolSpawnOptions } from '../scripts/tool-spawn.mjs';

it('runs tool shims through a shell on Windows only, where they are .cmd files', () => {
 expect(toolSpawnOptions({ platform: 'win32' })).toEqual({ shell: true });
 expect(toolSpawnOptions({ platform: 'darwin' })).toEqual({ shell: false });
 expect(toolSpawnOptions({ platform: 'linux' })).toEqual({ shell: false });
});

it('reports why a tool never started instead of printing NaN', () => {
 const result = spawnSync('om-missing-tool-shim', [], { encoding: 'utf8' });
 expect(spawnFailure({ result })).toContain('ENOENT');
 expect(spawnFailure({ result: { stdout: 'out ', stderr: 'err' } })).toBe('out err');
});
