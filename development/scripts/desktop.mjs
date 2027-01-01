#!/usr/bin/env node
/** Start OM in the desktop app (default) or the browser (--browser) with the cloud build for HEAD.
 * Flags: --browser serves Studio in the default browser instead of Electron; --no-open prints the sign-in link without opening it in browser mode; --build forces a local rebuild; --build-only prepares the build without starting; --no-build starts the last build as is; --dry-run only reports.
 * --dev (npm run dev, npm run desktop:dev): Studio uses workspace source through Vite; the server, agent and plugins use their last build.
 * --server-source: compile the server from workspace source while it runs, for server edits. Uses about 700 MB more memory. */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { hasTerminal, signInOnRequest, forwardStopSignals } from './signin-on-enter.mjs';

const root = process.cwd();
const stampFile = join(root, '.tmp/desktop-build-stamp');
const paths = ['apps', 'features', 'packages', 'content', 'development/scripts/build.mjs', 'development/scripts/build-agent-plugins.mjs', 'package.json', 'pnpm-lock.yaml'];
const packages = ['server', 'studio', 'agent', 'desktop'].flatMap(name => ['--filter', `@open-marketing/${name}...`]);

const git = ({ args }) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }).stdout;
const run = ({ command, args, ...options }) => spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options }).status ?? 1;

function sourceState({ commit }) {
    const untracked = git({ args: ['ls-files', '-o', '--exclude-standard', '--', ...paths] }).split('\n').filter(Boolean);
    const times = untracked.map(file => `${file}:${statSync(join(root, file)).mtimeMs}`);
    return createHash('sha256').update(commit).update(git({ args: ['ls-tree', 'HEAD', '--', ...paths] })).update(git({ args: ['diff', 'HEAD', '--', ...paths] })).update(times.join('\n')).digest('hex');
}

function findCloudRun({ commit }) {
    const listed = spawnSync('gh', ['run', 'list', '--commit', commit, '--limit', '10', '--json', 'databaseId,status,workflowName'], { cwd: root, encoding: 'utf8' });
    if (listed.status !== 0) return undefined;
    try {
        const runs = JSON.parse(listed.stdout);
        if (!Array.isArray(runs)) return undefined;
        return runs.find(candidate => candidate?.workflowName === 'tests' && Number.isInteger(candidate.databaseId));
    } catch { /* Malformed workflow output cannot identify a downloadable build. */
        return undefined;
    }
}

/** Fetch the cloud build for HEAD only when the local build inputs match it. */
function downloadCloudBuild({ commit }) {
    if (git({ args: ['status', '--porcelain', '--', ...paths] }).trim()) return false;
    const cloudRun = findCloudRun({ commit });
    if (!cloudRun) return false;
    const runId = String(cloudRun.databaseId);
    const folder = join(root, '.tmp/cloud-build');
    const fetched = () => {
        rmSync(folder, { recursive: true, force: true });
        return !run({ command: 'gh', args: ['run', 'download', runId, '--name', 'desktop-dist-' + commit, '--dir', folder], stdio: 'ignore' });
    };
    // The tests run publishes the build when its build job passes, long before the whole run ends, and
    // an unrelated failing test must not hide it. So try first, and wait only if it isn't there yet.
    if (!fetched()) {
        if (cloudRun.status === 'completed') return false;
        run({ command: 'gh', args: ['run', 'watch', runId], stdio: 'ignore' });
        if (!fetched()) return false;
    }
    rmSync(stampFile, { force: true });
    return run({ command: 'tar', args: ['-xzf', join(folder, 'desktop-dist.tgz')], stdio: 'ignore' }) === 0;
}

function buildLocally() {
    console.warn('Warning: --build runs tsrs locally.');
    rmSync(stampFile, { force: true });
    return run({ command: 'pnpm', args: ['--workspace-concurrency=1', ...packages, 'build'] })
        || run({ command: 'pnpm', args: ['om:build-plugins'] });
}

const commit = git({ args: ['rev-parse', 'HEAD'] }).trim();
const state = sourceState({ commit });
const current = existsSync(stampFile) && readFileSync(stampFile, 'utf8') === state;
const buildOnly = process.argv.includes('--build-only');
const localBuild = process.argv.includes('--build');
const devMode = process.argv.includes('--dev');
const serverSource = process.argv.includes('--server-source');
const needsBuild = !process.argv.includes('--no-build') && (buildOnly || localBuild || (!current && !serverSource));
if (process.argv.includes('--dry-run')) {
    const action = localBuild ? 'Would build locally with tsrs' : 'Would fetch the cloud build';
    console.log(needsBuild ? action : 'Would use the existing build');
    process.exit(0);
}
if (needsBuild && localBuild) {
    const failed = buildLocally();
    if (failed) process.exit(failed);
}
if (needsBuild && !localBuild) {
    if (downloadCloudBuild({ commit })) {
        mkdirSync(dirname(stampFile), { recursive: true });
        writeFileSync(stampFile, state);
    } else if (devMode && !buildOnly && existsSync(join(root, 'apps/server/dist/composition/serve.js'))) {
        // Edited source has no cloud build, which is normal in dev; only Studio edits are live.
        console.warn(`No cloud build for ${commit}: the server runs from the last build, so server edits do not show. Add --server-source to compile them while it runs.`);
    } else {
        console.error(`Cloud build unavailable for ${commit}. Fetch it with gh run download <run-id> --name desktop-dist-${commit} and extract desktop-dist.tgz at the repo root, or push and wait for CI. Use --no-build to start with existing output.`);
        process.exit(1);
    }
}
if (buildOnly) process.exit(0);
const serverDevLoader = serverSource ? new URL('./server-dev-source.mjs', import.meta.url).href : undefined;
const env = { ...process.env,
    OM_NODE_EXECUTABLE: process.execPath,
    OM_SERVER_ENTRY: join(root, serverSource ? 'apps/server/src/composition/serve.ts' : 'apps/server/dist/composition/serve.js'),
    OM_DEV_SERVER_LOADER: serverDevLoader,
    OM_STATE_ROOT: process.env.OM_STATE_ROOT ?? join(homedir(), '.open-marketing') };

/** Run only the local server on the desktop app's port and open Studio in the default browser. Enter (or SIGUSR2) gives a new sign-in link; Ctrl+C or SIGTERM stops it. */
function serveInBrowser() {
    const serverArgs = serverDevLoader ? ['--import', serverDevLoader, env.OM_SERVER_ENTRY] : [env.OM_SERVER_ENTRY];
    const server = spawn(process.execPath, serverArgs, { cwd: root, stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
        env: { ...env, OM_SIGNIN_CHANNEL: 'launcher', OM_MODE: 'local-sandbox', OM_HOST: '127.0.0.1', OM_PORT: process.env.OM_PORT ?? '43120' } });
    const noOpen = process.argv.includes('--no-open');
    const open = ({ url }) => spawnSync(process.platform === 'darwin' ? 'open' : 'xdg-open', [url]);
    const enter = hasTerminal({ input: process.stdin, pid: process.pid });
    signInOnRequest({ input: enter ? process.stdin : undefined, signals: process, server, open, print: console.log, noOpen });
    forwardStopSignals({ signals: process, server });
    server.stdout.on('data', chunk => {
        const ready = String(chunk).match(/^OM_READY (.+)$/m);
        if (!ready) return process.stdout.write(chunk);
        const { studioUrl } = JSON.parse(ready[1]);
        console.log('Open Marketing is running at ' + studioUrl + ' (Ctrl+C stops it)');
        if (enter) console.log('Press Enter for a new sign-in link.');
        if (!noOpen) open({ url: studioUrl });
    });
    return new Promise(resolve => server.on('exit', code => resolve(code ?? 1)));
}

const studioDevUrl = 'http://127.0.0.1:5199/';

/** Start Vite on Studio's source and wait until it answers; the server proxies Studio to it. */
async function startStudioDev() {
    const vite = spawn(join(root, 'apps/studio/node_modules/.bin/vite'), ['--config', join(root, 'development/scripts/studio-dev.vite.config.mjs')],
        { cwd: join(root, 'apps/studio'), stdio: 'inherit' });
    for (let attempt = 0; attempt < 120; attempt++) {
        if (vite.exitCode !== null) break;
        if (await fetch(studioDevUrl).then(response => response.ok, () => { /* Connection refusals are expected until the dev server starts. */ return false; })) return vite;
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    vite.kill();
    console.error('Vite did not start on ' + studioDevUrl);
    return process.exit(1);
}

const vite = devMode ? await startStudioDev() : undefined;
if (vite) env.OM_STUDIO_DEV_URL = studioDevUrl;
const code = process.argv.includes('--browser') ? await serveInBrowser() : run({ command: 'pnpm', args: ['--filter', '@open-marketing/desktop', 'start'], env });
vite?.kill();
process.exit(code);
