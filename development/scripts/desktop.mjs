#!/usr/bin/env node
/** Start the desktop app, rebuilding only when tracked or untracked source changed since the last build.
 * Paused campaign creation is on by default here; OM_CAMPAIGN_WRITES=off npm run desktop turns it off.
 * Flags: --build forces a rebuild; --build-only rebuilds without starting; --no-build starts the last build as is; --dry-run only reports. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const root = process.cwd();
const stampFile = join(root, '.tmp/desktop-build-stamp');
const paths = ['apps', 'features', 'packages', 'content', 'development/scripts/build.mjs', 'development/scripts/build-agent-plugins.mjs', 'package.json', 'pnpm-lock.yaml', '.pnpmfile.cjs'];
const packages = ['server', 'studio', 'agent', 'desktop'].flatMap(name => ['--filter', `@open-marketing/${name}...`]);

const git = ({ args }) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }).stdout;
const run = ({ command, args }, options = {}) => spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options }).status ?? 1;

function sourceState() {
    const untracked = git({ args: ['ls-files', '-o', '--exclude-standard', '--', ...paths] }).split('\n').filter(Boolean);
    const times = untracked.map(file => `${file}:${statSync(join(root, file)).mtimeMs}`);
    return createHash('sha256').update(git({ args: ['ls-tree', 'HEAD', '--', ...paths] })).update(git({ args: ['diff', 'HEAD', '--', ...paths] })).update(times.join('\n')).digest('hex');
}

const state = sourceState();
const current = existsSync(stampFile) && readFileSync(stampFile, 'utf8') === state;
const buildOnly = process.argv.includes('--build-only');
const needsBuild = !process.argv.includes('--no-build') && (buildOnly || process.argv.includes('--build') || !current);
if (process.argv.includes('--dry-run')) {
    console.log(needsBuild ? 'Would rebuild, then start' : 'Up to date: would start without building');
    process.exit(0);
}
if (needsBuild) {
    const failed = run({ command: 'pnpm', args: ['--workspace-concurrency=1', ...packages, 'build'] }) || run({ command: 'pnpm', args: ['om:build-plugins'] });
    if (failed) process.exit(failed);
    mkdirSync(dirname(stampFile), { recursive: true });
    writeFileSync(stampFile, state);
}
if (buildOnly) process.exit(0);
process.exit(run({ command: 'pnpm', args: ['--filter', '@open-marketing/desktop', 'start'] }, { env: { ...process.env,
    OM_CAMPAIGN_WRITES: process.env.OM_CAMPAIGN_WRITES ?? 'paused',
    OM_NODE_EXECUTABLE: process.execPath,
    OM_SERVER_ENTRY: join(root, 'apps/server/dist/composition/serve.js'),
    OM_STATE_ROOT: process.env.OM_STATE_ROOT ?? join(homedir(), '.open-marketing') } }));
