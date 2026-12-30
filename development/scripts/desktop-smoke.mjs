#!/usr/bin/env node
/** Install-and-launch smoke test for a packaged desktop installer: a macOS DMG or the Windows NSIS exe.
 * macOS mounts the image read-only and copies the app out; Windows runs the installer silently into a
 * throwaway directory; an unpacked Linux build (release/linux-unpacked, run under xvfb-run) is copied, for
 * trying this check locally. The app is launched with a throwaway home and a loopback debugging port. It must
 * import its server and agent with its own Node, answer /health, open a mounted Studio window, keep both
 * processes running and log no missing module or crash (desktop-launch-checks.mjs). The app and everything
 * it started are always stopped and the install removed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
 assertHealthy, assertIsolated, assertPage, captureOutput, checkImports, failureReport, fatal, inspectPage,
 killLeftovers, launchArguments, launchEnvironment, listProcesses,
} from './desktop-launch-checks.mjs';

const appName = 'Open Marketing';
const installerKinds = { '.dmg': 'darwin', '.exe': 'win32' };
const platforms = ['darwin', 'win32', 'linux'];
/** How long both processes must stay up, unchanged, after the page has mounted. */
const settleMs = 10_000;
const probeTimeoutMs = 10_000;
const defaultPort = 43120;
const defaultTimeoutMs = 120_000;
const retryIntervalMs = 1000;
// The Windows NSIS install and the Intel Mac app copy can both exceed the default command timeout.
const installTimeoutMs = 600_000;

/** CLI boundary: validate the installer path, health port, window title and deadline.
 * @example parseSmokeOptions({ args: ['--installer', 'Open-Marketing-mac-arm64.dmg'] });
 * @complexity O(1) argument parsing.
 */
export function parseSmokeOptions({ args }) {
 const { values } = parseArgs({ args, options: {
  installer: { type: 'string' }, port: { type: 'string' }, title: { type: 'string' }, timeout: { type: 'string' },
 }, strict: true });
 const usage = 'Usage: node development/scripts/desktop-smoke.mjs --installer <Open-Marketing-*.dmg|.exe|linux-unpacked> [--port 43120] [--title "Open Marketing"] [--timeout 120000]';
 if (!values.installer) throw new Error(usage);
 const kind = basename(values.installer) === 'linux-unpacked' ? 'linux' : installerKinds[extname(values.installer).toLowerCase()];
 if (!kind) throw new Error(`The installer must be a .dmg or .exe (or a linux-unpacked folder). ${usage}`);
 return {
  installer: resolve(values.installer), kind,
  port: values.port ? positiveInteger({ value: values.port, name: 'port', max: 65535 }) : defaultPort,
  title: values.title ?? appName,
  timeoutMs: values.timeout ? positiveInteger({ value: values.timeout, name: 'timeout' }) : defaultTimeoutMs,
 };
}

/** Reject non-integer or out-of-range numeric options at the CLI boundary. */
function positiveInteger({ value, name, max = Number.MAX_SAFE_INTEGER }) {
 const parsed = Number(value);
 if (!Number.isInteger(parsed) || parsed <= 0 || parsed > max) throw new Error(`--${name} must be a positive integer`);
 return parsed;
}

/** The fixed loopback health route the packaged server serves. */
export function healthUrl({ port }) {
 return `http://127.0.0.1:${port}/health`;
}

/** Only the server's explicit ready envelope counts as healthy. */
export function healthyBody({ status, body }) {
 return status === 200 && body?.ok === true && body.value?.ready === true;
}

/** Studio sets a page-specific title after mounting. Explicit title overrides stay exact. */
export function windowTitleFromTargets({ targets, title, origin }) {
 if (!Array.isArray(targets)) return undefined;
 const page = targets.find(target => target?.type === 'page' && matchesWindowTitle({ actual: target.title, expected: title })
  && (!origin || (URL.canParse(target.url) && new URL(target.url).origin === origin)));
 return page?.title;
}

function matchesWindowTitle({ actual, expected }) {
 if (typeof actual !== 'string') return false;
 const title = actual.trim();
 return title === expected || (expected === appName && title.endsWith(` · ${appName}`));
}

/** Repeat one failing probe until it succeeds or the injected deadline passes.
 * All time and waiting are injected so the contract is testable without timers.
 */
export async function retryUntil({ attempt, timeoutMs, now, sleep, intervalMs = retryIntervalMs }) {
 const deadline = now() + timeoutMs;
 let lastError;
 for (;;) {
  try {
   return await attempt();
  } catch (error) {
   lastError = waitable({ error });
  }
  if (now() >= deadline) throw new Error(`Not ready within ${timeoutMs}ms: ${lastError?.message ?? lastError}`);
  await sleep({ ms: intervalMs });
 }
}

/** The error to keep retrying past; one that waiting cannot fix is thrown at once. */
function waitable({ error }) {
 if (error.fatal) throw error;
 return error;
}

/** Platform install steps: each returns the launchable executable and can be replaced in tests. */
const installers = {
 darwin: ({ installer, installDir, tempDir }) => {
  const mountPoint = tempDir({ prefix: 'om-dmg-mount-' });
  const appPath = join(installDir, `${appName}.app`);
  try {
   runCommand({ command: 'hdiutil', args: ['attach', '-nobrowse', '-readonly', '-mountpoint', mountPoint, installer] });
   runCommand({ command: 'ditto', args: [join(mountPoint, `${appName}.app`), appPath], timeoutMs: installTimeoutMs });
  } finally {
   runCommand({ command: 'hdiutil', args: ['detach', mountPoint], optional: true });
   rmSync(mountPoint, { recursive: true, force: true });
  }
  runCommand({ command: 'xattr', args: ['-dr', 'com.apple.quarantine', appPath], optional: true });
  return { app: appPath, executable: join(appPath, 'Contents', 'MacOS', appName), resources: join(appPath, 'Contents', 'Resources') };
 },
 // NSIS oneClick installers take /S for silent and /D=<dir> (last, unquoted) for the target directory.
 win32: ({ installer, installDir }) => {
  runCommand({ command: installer, args: ['/S', `/D=${installDir}`], timeoutMs: installTimeoutMs });
  return { app: installDir, executable: join(installDir, `${appName}.exe`), resources: join(installDir, 'resources') };
 },
 linux: ({ installer, installDir }) => {
  cpSync(installer, installDir, { recursive: true, verbatimSymlinks: true });
  return { app: installDir, executable: join(installDir, 'open-marketing-desktop'), resources: join(installDir, 'resources') };
 },
};

/** One native effect object for the real run; every step is replaceable in tests.
 * @complexity O(1) state; commands and probes are bounded by the smoke deadline.
 */
export function nativeEffects({ platform = process.platform, run = spawnSync, removeDirectory = rm } = {}) {
 if (!platforms.includes(platform)) throw new Error('The desktop smoke test requires macOS, Windows or Linux.');
 let output = { text: () => '' };
 return {
  tempDir: ({ prefix }) => mkdtempSync(join(tmpdir(), prefix)),
  freePort,
  install: ({ installer, installDir, tempDir }) => installers[platform]({ installer, installDir, tempDir }),
  checkImports: ({ resources, home }) => checkImports({ resources, home, platform }),
  launch: ({ executable, home, debugPort }) => {
   const app = spawn(executable, launchArguments({ home, debugPort, platform }),
    { env: launchEnvironment({ env: process.env, home }), stdio: ['ignore', 'pipe', 'pipe'] });
   output = captureOutput({ app });
   app.once('error', error => console.error(`The app could not be started: ${error.message}`));
   return app;
  },
  // A helper that outlives the app holds these pipes open, which would keep this script running.
  stopApp: async ({ app }) => {
   try { await stopApp({ app, platform, run }); }
   finally { app?.stdout?.destroy(); app?.stderr?.destroy(); }
  },
  // Windows has no `ps`; taskkill /T already ends the tree there.
  killLeftovers: ({ installDir }) => { if (platform !== 'win32') killLeftovers({ marker: basename(installDir) }); },
  processes: ({ installDir }) => platform === 'win32' ? undefined : listProcesses({ marker: basename(installDir) }),
  fetchHealth: async ({ url }) => {
   const response = await fetch(url, { signal: AbortSignal.timeout(probeTimeoutMs) });
   const body = await response.json().catch(() => { /* Non-JSON replies fail the readiness check below. */ return undefined; });
   if (!healthyBody({ status: response.status, body })) throw new Error(`${url} returned ${response.status}`);
   return body;
  },
  fetchTitle: async ({ debugPort, title, origin }) => {
   const matched = windowTitleFromTargets({ targets: await debuggerTargets({ debugPort }), title, origin });
   if (!matched) throw new Error(`No "${title}" window at ${origin}`);
   return matched;
  },
  checkPage: async ({ debugPort, origin }) => {
   const page = (await debuggerTargets({ debugPort })).find(target => target.type === 'page' && target.url.startsWith(origin));
   if (!page) throw new Error(`No window at ${origin}`);
   assertPage(await inspectPage({ url: page.webSocketDebuggerUrl }));
  },
  assertHealthy: ({ app, home }) => assertHealthy({ app, home, output: output.text() }),
  assertIsolated,
  now: () => Date.now(),
  sleep: ({ ms }) => new Promise(resolveSleep => setTimeout(resolveSleep, ms)),
  remove: ({ path }) => {
   if (platform !== 'win32') allowRemoval({ path });
   return removeDirectory(path, { recursive: true, force: true,
    ...(platform === 'win32' ? { maxRetries: 12, retryDelay: 250 } : {}) });
  },
  dumpLogs: ({ home, app }) => console.error(failureReport({ app, home, output: output.text() })),
 };
}

/** Make every folder under `path` writable so it can be removed: the app installs its packages read-only.
 * Links are never followed, so nothing outside `path` changes.
 * @complexity O(entries under path).
 */
function allowRemoval({ path }) {
 const entry = lstatSync(path, { throwIfNoEntry: false });
 if (!entry?.isDirectory()) return;
 chmodSync(path, entry.mode | 0o700);
 for (const name of readdirSync(path)) allowRemoval({ path: join(path, name) });
}

/** @returns {Promise<Array<{ type: string, url: string, webSocketDebuggerUrl: string }>>} */
async function debuggerTargets({ debugPort }) {
 const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(probeTimeoutMs) });
 if (!response.ok) throw new Error(`Debugger returned ${response.status}`);
 return response.json();
}

/** Install, launch, verify and always clean up. Failures propagate after cleanup.
 * @example await smokeInstaller({ options, effects: nativeEffects() });
 * @complexity O(steps) with bounded readiness loops; no unbounded waiting.
 */
export async function smokeInstaller({ options, effects }) {
 const installDir = effects.tempDir({ prefix: 'om-smoke-install-' });
 const home = effects.tempDir({ prefix: 'om-smoke-home-' });
 let app;
 let probeFailed = false;
 try {
  const installed = effects.install({ installer: options.installer, installDir, tempDir: effects.tempDir });
  effects.checkImports({ resources: installed.resources, home });
  const debugPort = await effects.freePort();
  app = effects.launch({ executable: installed.executable, home, debugPort });
  const title = await verifyLaunch({ options, effects, app, home, installDir, debugPort });
  return { app: installed.app, title };
 } catch (error) {
  probeFailed = true;
  effects.dumpLogs?.({ home, app });
  throw error;
 } finally {
  await cleanupSmoke({ effects, app, installDir, paths: [installDir, home], probeFailed });
 }
}

/** Server health, then the window, the mounted page and both processes, then a settle period in which
 * nothing may crash or be restarted.
 */
async function verifyLaunch({ options, effects, app, home, installDir, debugPort }) {
 const origin = `http://127.0.0.1:${options.port}`;
 const wait = ({ probe }) => retryUntil({ attempt: async () => { effects.assertHealthy({ app, home }); return probe(); },
  timeoutMs: options.timeoutMs, now: effects.now, sleep: effects.sleep });
 await wait({ probe: () => effects.fetchHealth({ url: healthUrl({ port: options.port }) }) });
 const title = await wait({ probe: () => effects.fetchTitle({ debugPort, title: options.title, origin }) });
 await wait({ probe: () => effects.checkPage({ debugPort, origin }) });
 const running = await wait({ probe: () => requireProcesses({ processes: effects.processes({ installDir }) }) });
 await effects.sleep({ ms: settleMs });
 effects.assertHealthy({ app, home });
 effects.assertIsolated({ home });
 requireSameProcesses({ before: running, after: effects.processes({ installDir }) });
 await effects.checkPage({ debugPort, origin });
 return title;
}

/** `undefined` means the platform cannot list processes (Windows). */
function requireProcesses({ processes }) {
 if (!processes) return undefined;
 const missing = ['server', 'agent'].filter(name => !processes[name]);
 if (missing.length) throw new Error(`No running ${missing.join(' or ')} process`);
 return processes;
}

function requireSameProcesses({ before, after }) {
 if (!before) return;
 const changed = ['server', 'agent'].filter(name => before[name] !== after[name]);
 if (changed.length) throw fatal({ message: `The ${changed.join(' and ')} process exited shortly after start-up` });
}

/** Attempt every cleanup step even when an earlier one fails. */
async function cleanupSmoke({ effects, app, installDir, paths, probeFailed }) {
 const failures = [];
 const attempt = async ({ step }) => { try { await step(); } catch (error) { failures.push(error); } };
 await attempt({ step: () => effects.stopApp({ app }) });
 await attempt({ step: () => effects.killLeftovers({ installDir }) });
 for (const path of paths) await attempt({ step: () => effects.remove({ path }) });
 if (!failures.length) return;
 const error = new AggregateError(failures, failures.map(error => error.message).join('\n'));
 if (!probeFailed) throw error;
 console.error(`Desktop smoke cleanup failed: ${error.message}`);
}

/** Reserve and release a loopback port for the debugger endpoint. */
function freePort() {
 return new Promise((resolvePort, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
   const { port } = server.address();
   server.close(error => error ? reject(error) : resolvePort(port));
  });
 });
}

/** Synchronous bounded command; optional cleanup steps keep their best-effort semantics. */
function runCommand({ command, args, optional = false, timeoutMs = 120_000 }) {
 const result = spawnSync(command, args, { encoding: 'utf8', timeout: timeoutMs });
 if (result.status !== 0 && !optional) throw new Error(`${command} ${args.join(' ')} failed (status ${result.status}, signal ${result.signal}, ${result.error?.code ?? 'no spawn error'}): ${(result.stderr || result.stdout || '').trim()}`);
 return result.stdout;
}

/** Ask the app to drain, then force it only after the bounded grace period.
 * Windows has no graceful signal: taskkill /T ends the app and the server it owns.
 */
async function stopApp({ app, platform, run }) {
 if (!app || app.exitCode !== null || app.signalCode !== null) return;
 if (platform === 'win32') return stopWindowsApp({ app, run });
 app.kill('SIGTERM');
 if (await waitForExit({ app, timeoutMs: 20_000 })) return;
 app.kill('SIGKILL');
 await waitForExit({ app, timeoutMs: 5000 });
}

/** Prefer tree cleanup and force the owned child directly if taskkill fails or stalls. */
async function stopWindowsApp({ app, run }) {
 const systemRoot = process.env.SystemRoot;
 const command = systemRoot ? join(systemRoot, 'System32', 'taskkill.exe') : 'taskkill.exe';
 const result = run(command, ['/pid', String(app.pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 });
 if (result.status === 0 && await waitForExit({ app, timeoutMs: 20_000 })) return;
 app.kill();
 if (await waitForExit({ app, timeoutMs: 5000 })) return;
 throw new Error(`Windows desktop did not exit after taskkill (status ${result.status}, ${result.error?.code ?? 'no spawn error'}) and direct termination`);
}

/** Resolve once the child exits or the deadline expires. */
function waitForExit({ app, timeoutMs }) {
 return new Promise(resolveExit => {
  if (app.exitCode !== null || app.signalCode !== null) return resolveExit(true);
  const timer = setTimeout(() => { app.off('exit', onExit); resolveExit(false); }, timeoutMs);
  function onExit() { clearTimeout(timer); resolveExit(true); }
  app.once('exit', onExit);
  if (app.exitCode !== null || app.signalCode !== null) onExit();
 });
}

async function main({ args }) {
 const options = parseSmokeOptions({ args });
 const result = await smokeInstaller({ options, effects: nativeEffects({}) });
 console.log(`Desktop smoke test passed: ${result.app} (title "${result.title}", health port ${options.port})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
 try { await main({ args: process.argv.slice(2) }); }
 catch (error) { console.error(`Desktop smoke test failed: ${error.message}`); process.exitCode = 1; }
}
