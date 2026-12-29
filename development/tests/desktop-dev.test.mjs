import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, it } from 'vitest';

/** Exercise the real desktop launcher with stale workspace output and no running services. */
it('compiles the server from source only when asked, and runs the build in dev and ordinary launches', () => {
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
  expect(launch({ flags: ['--dev'] })).toBe('dist\n');
  expect(launch({ flags: ['--dev', '--server-source'] })).toBe('source\n');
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

const commit = '1234567890abcdef1234567890abcdef12345678';

it.each(['missing', 'download failed', 'dirty'])('avoids pnpm and a compiler when the cloud build is unusable (%s)', scenario => {
 const root = mkdtempSync(join(tmpdir(), 'om-desktop-cloud-'));
 try {
  const launcher = resolve(import.meta.dirname, '../scripts/desktop.mjs');
  const buildSpawned = join(root, 'build-spawned');
  const trapBuild = ': > "$OM_BUILD_SPAWNED"; exit 97';
  const commands = {
   git: `case "$1" in
    rev-parse) echo '${commit}' ;;
    status) [ "$OM_CLOUD_SCENARIO" = dirty ] && echo ' M apps/server/src/serve.ts' ;;
   esac
   exit 0`,
   gh: `case "$2" in
    list) if [ "$OM_CLOUD_SCENARIO" = missing ]; then echo '[]'; else
     echo '[{"workflowName":"tests","databaseId":42,"status":"completed"}]'
    fi ;;
    download) echo 'artifact unavailable' >&2; exit 1 ;;
   esac`,
   pnpm: trapBuild,
   tsc: trapBuild,
   tsrs: trapBuild,
  };
  for (const [command, script] of Object.entries(commands)) {
   writeFileSync(join(root, command), '#!/bin/sh\n' + script, { mode: 0o700 });
  }
  const result = spawnSync(process.execPath, [launcher], {
   cwd: root, env: { ...process.env, PATH: root + ':' + process.env.PATH, OM_CLOUD_SCENARIO: scenario, OM_BUILD_SPAWNED: buildSpawned },
   encoding: 'utf8', timeout: 6000,
  });
  expect(existsSync(buildSpawned), 'pnpm or a compiler was spawned').toBe(false);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr.trim()).toMatch(new RegExp(`^[^\\n]*${commit}[^\\n]*gh run download[^\\n]*--no-build[^\\n]*$`));
 } finally { rmSync(root, { recursive: true, force: true }); }
});

it('starts dev from the last build when the edited source has no cloud build', () => {
 const root = mkdtempSync(join(tmpdir(), 'om-desktop-stale-'));
 try {
  const files = {
   git: `#!/bin/sh\ncase "$1" in rev-parse) echo '${commit}' ;; status) echo ' M apps/server/src/serve.ts' ;; esac`,
   'apps/server/dist/composition/serve.js': 'console.log("dist");',
   'apps/studio/node_modules/.bin/vite': '#!/usr/bin/env node\nsetTimeout(() => {}, 10000);',
   'vite-ready.mjs': 'globalThis.fetch = async () => ({ ok: true });',
  };
  for (const [file, contents] of Object.entries(files)) {
   mkdirSync(dirname(join(root, file)), { recursive: true });
   writeFileSync(join(root, file), contents, { mode: 0o700 });
  }
  const launcher = resolve(import.meta.dirname, '../scripts/desktop.mjs');
  const result = spawnSync(process.execPath, ['--import', join(root, 'vite-ready.mjs'), launcher, '--dev', '--browser', '--no-open'], {
   cwd: root, env: { ...process.env, PATH: root + ':' + process.env.PATH, OM_STATE_ROOT: join(root, 'state') },
   encoding: 'utf8', timeout: 6000,
  });
  expect(result.stdout).toBe('dist\n');
  expect(result.stderr).toContain('server edits do not show');
  expect(result.status).toBe(0);
 } finally { rmSync(root, { recursive: true, force: true }); }
});
