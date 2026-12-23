import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import workspace from '../../package.json' with { type: 'json' };
import server from '../../apps/server/package.json' with { type: 'json' };
import chartjs from '../../content/plugins/charts-chartjs/package.json' with { type: 'json' };
import echarts from '../../content/plugins/charts-echarts/package.json' with { type: 'json' };

const sharedPins = { ...server.dependencies, ...workspace.devDependencies };

it.each([
 { directory: 'charts-chartjs', manifest: chartjs },
 { directory: 'charts-echarts', manifest: echarts },
])('keeps the $directory standalone lockfile in sync', ({ directory, manifest }) => {
 const lockfile = new URL(`../../content/plugins/${directory}/pnpm-lock.yaml`, import.meta.url);
 const { importers } = parse(readFileSync(lockfile, 'utf8'));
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
});
