import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { spawnFailure, toolSpawnOptions } from '../scripts/tool-spawn.mjs';

it.each(['render', 'segments'])('builds the declared %s exports', (directory) => {
 const root = new URL(`../parked/${directory}/`, import.meta.url);
 const manifest = new URL('package.json', root);
 const { exports: { '.': entry } } = JSON.parse(readFileSync(manifest, 'utf8'));
 const result = spawnSync('pnpm', ['run', 'build'], {
  cwd: fileURLToPath(root), encoding: 'utf8', timeout: 25_000, ...toolSpawnOptions(),
 });
 expect(result.status, spawnFailure({ result })).toBe(0);
 for (const bundle of [entry.import, entry.require]) {
  const loaded = spawnSync(process.execPath, [fileURLToPath(new URL(bundle, root))], {
   encoding: 'utf8', timeout: 2_000,
  });
  expect(loaded.status, spawnFailure({ result: loaded })).toBe(0);
 }
 expect(existsSync(new URL(entry.types, root))).toBe(true);
}, 30_000);
