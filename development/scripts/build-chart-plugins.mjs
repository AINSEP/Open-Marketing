import { spawnSync } from 'node:child_process';
import { globSync, readFileSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');

// Bundles embed Jini's chart schema, so their bytes depend on the pinned release.
// The owner rebuilds them in CI only; a local rebuild could silently ship a different schema.
if (!process.env.CI) throw new Error('Chart provider bundles are rebuilt in CI only (om:build-charts).');

function run({ args }) {
 // The scratch install sits outside the workspace, so its fresh Jini release needs the age gate lifted explicitly.
 const result = spawnSync('pnpm', args, { cwd: root, stdio: 'inherit', env: { ...process.env, npm_config_minimum_release_age: '0' } });
 if (result.error) throw result.error;
 if (result.status !== 0) process.exit(result.status ?? 1);
}

for (const manifestPath of globSync('content/plugins/*/package.json', { cwd: root }).sort()) {
 const manifest = JSON.parse(readFileSync(resolve(root, manifestPath), 'utf8'));
 if (typeof manifest.scripts?.['build:artifact'] !== 'string') continue;
 const directory = dirname(manifestPath);
 console.log(`Rebuilding ${directory}`);
 run({ args: ['--dir', directory, 'install', '--ignore-workspace', '--no-frozen-lockfile', '--config.minimum-release-age=0'] });
 run({ args: ['--dir', directory, 'run', 'build:artifact'] });
 rmSync(resolve(root, directory, 'pnpm-lock.yaml'), { force: true });
}
