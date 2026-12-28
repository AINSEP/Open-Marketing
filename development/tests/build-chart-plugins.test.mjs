import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { lockfileErrors } from '../scripts/repo-gates.mjs';
import workspace from '../../package.json' with { type: 'json' };
import server from '../../apps/server/package.json' with { type: 'json' };
import chartjs from '../../content/plugins/charts-chartjs/package.json' with { type: 'json' };
import echarts from '../../content/plugins/charts-echarts/package.json' with { type: 'json' };

const sharedPins = { ...server.dependencies, ...workspace.devDependencies };

vi.mock('node:child_process', () => ({ spawnSync: vi.fn(() => ({ status: 0 })) }));
vi.mock(import('../scripts/tool-spawn.mjs'), async (importOriginal) => {
 const { toolSpawnOptions } = await importOriginal();
 return { toolSpawnOptions: () => toolSpawnOptions({ platform: 'win32' }) };
});

it('runs each chart install and build through the Windows pnpm shim shell', async () => {
 vi.stubEnv('CI', 'true');
 try {
  await import('../scripts/build-chart-plugins.mjs');
 } finally {
  vi.unstubAllEnvs();
 }
 expect(spawnSync).toHaveBeenCalledTimes(4);
 for (const [command, , options] of vi.mocked(spawnSync).mock.calls) {
  expect(command).toBe('pnpm');
  expect(options?.shell).toBe(true);
 }
});

it.each([
 { directory: 'charts-chartjs', manifest: chartjs },
 { directory: 'charts-echarts', manifest: echarts },
])('keeps the $directory standalone lockfile in sync', ({ directory, manifest }) => {
 const lockfile = new URL(`../../content/plugins/${directory}/pnpm-lock.yaml`, import.meta.url);
 const text = readFileSync(lockfile, 'utf8');
 const { importers } = parse(text);
 const importer = importers['.'];

 for (const section of ['dependencies', 'devDependencies']) {
  const declared = manifest[section] ?? {};
  const locked = importer[section] ?? {};
  expect(Object.keys(locked).sort(), section).toEqual(Object.keys(declared).sort());

  for (const [name, specifier] of Object.entries(declared)) {
   expect(locked[name].specifier, name).toBe(specifier);
   if (Object.hasOwn(sharedPins, name)) expect(specifier, `${name} workspace pin`).toBe(sharedPins[name]);
   if (/^\d+\.\d+\.\d+/.test(specifier)) expect(locked[name].version.split('(', 1)[0], `${name} locked version`).toBe(specifier);
  }
 }
 // The chart typecheck installs from this lockfile alone, so it needs the same tsrs binaries as the root one.
 expect(lockfileErrors({ lockfile: text, version: workspace.devDependencies.tsrs })).toEqual([]);
});
