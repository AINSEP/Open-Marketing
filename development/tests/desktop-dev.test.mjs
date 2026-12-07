import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, it } from 'vitest';

/** Exercise the real desktop launcher with stale workspace output and no running services. */
it('loads changed workspace source in desktop dev and dist in ordinary launch', () => {
 const root = mkdtempSync(join(tmpdir(), 'om-desktop-dev-'));
 const repo = resolve(import.meta.dirname, '../..');
 try {
  cpSync(join(repo, 'development/scripts'), join(root, 'development/scripts'), { recursive: true });
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
  writeFixture({ root });
  const state = join(root, 'state');
  const launch = ({ flags }) => execFileSync(process.execPath, [
   '--import', join(root, 'vite-ready.mjs'), 'development/scripts/desktop.mjs', '--no-build', '--browser', '--no-open', ...flags,
  ], { cwd: root, env: { OM_STATE_ROOT: state, OM_PORT: '0', PATH: process.env.PATH }, encoding: 'utf8', timeout: 6000 });
  expect(launch({ flags: [] })).toBe('dist\n');
  expect(launch({ flags: ['--dev'] })).toBe('source\n');
 } finally { rmSync(root, { recursive: true, force: true }); }
}, 15000);

/** The server entries are identical so the test distinguishes dependency resolution, not entry selection. */
function writeFixture({ root }) {
 const entry = 'import { version } from "@open-marketing/dev-sample"; console.log(version);';
 const files = {
  'package.json': '{"type":"module"}',
  'pnpm-workspace.yaml': 'packages:\n  - features/*\n',
  'features/dev-sample/package.json': JSON.stringify({
   name: '@open-marketing/dev-sample', type: 'module', om: { kind: 'feature' },
   exports: { '.': { types: './index.ts', import: './dist/index.js' } },
  }),
  'features/dev-sample/dist/index.js': 'export const version = "dist";',
  'features/dev-sample/index.ts': 'export { version } from "./version.js";',
  'features/dev-sample/version.ts': 'enum Build { Source = "source" } export const version = Build.Source;',
  'apps/server/src/composition/serve.ts': entry,
  'apps/server/dist/composition/serve.js': entry,
  'apps/studio/node_modules/.bin/vite': '#!/usr/bin/env node\nsetTimeout(() => {}, 10000);',
  'vite-ready.mjs': 'globalThis.fetch = async () => ({ ok: true });',
 };
 for (const [file, contents] of Object.entries(files)) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, { mode: 0o700 });
 }
 const scope = join(root, 'apps/server/node_modules/@open-marketing');
 mkdirSync(scope, { recursive: true });
 symlinkSync(join(root, 'features/dev-sample'), join(scope, 'dev-sample'), 'dir');
}
