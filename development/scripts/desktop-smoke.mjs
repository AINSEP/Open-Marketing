#!/usr/bin/env node
/** Install-and-launch smoke test for a packaged desktop installer: a macOS DMG or the Windows NSIS exe.
 * macOS mounts the image read-only and copies the app out; Windows runs the installer silently into a
 * throwaway directory. The app is launched with a throwaway home and a loopback debugging port, then the
 * Studio window title and the local server health endpoint are checked. The app is always stopped and
 * the install removed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const appName = 'Open Marketing';
const installerKinds = { '.dmg': 'darwin', '.exe': 'win32' };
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
 const usage = 'Usage: node development/scripts/desktop-smoke.mjs --installer <Open-Marketing-*.dmg|.exe> [--port 43120] [--title "Open Marketing"] [--timeout 120000]';
 if (!values.installer) throw new Error(usage);
 const kind = installerKinds[extname(values.installer).toLowerCase()];
 if (!kind) throw new Error(`The installer must be a .dmg or .exe. ${usage}`);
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
   lastError = error;
  }
  if (now() >= deadline) throw new Error(`Not ready within ${timeoutMs}ms: ${lastError?.message ?? lastError}`);
  await sleep({ ms: intervalMs });
 }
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
  return { app: appPath, executable: join(appPath, 'Contents', 'MacOS', appName) };
 },
 // NSIS oneClick installers take /S for silent and /D=<dir> (last, unquoted) for the target directory.
 win32: ({ installer, installDir }) => {
  runCommand({ command: installer, args: ['/S', `/D=${installDir}`], timeoutMs: installTimeoutMs });
  return { app: installDir, executable: join(installDir, `${appName}.exe`) };
 },
};

/** One native effect object for the real run; every step is replaceable in tests.
 * @complexity O(1) state; commands and probes are bounded by the smoke deadline.
 */
export function nativeEffects({ platform = process.platform, run = spawnSync, removeDirectory = rm } = {}) {
 if (!Object.values(installerKinds).includes(platform)) throw new Error('The desktop smoke test requires macOS or Windows.');
 return {
  tempDir: ({ prefix }) => mkdtempSync(join(tmpdir(), prefix)),
  freePort,
  install: ({ installer, installDir, tempDir }) => installers[platform]({ installer, installDir, tempDir }),
  launch: ({ executable, home, debugPort }) => spawn(executable, [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${join(home, 'user-data')}`], {
   // The smoke launch is the self-test: it must never reach the update feed.
   env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'), OM_DESKTOP_DISABLE_UPDATER: '1' }, stdio: ['ignore', 'inherit', 'inherit'],
  }),
  stopApp: ({ app }) => stopApp({ app, platform, run }),
  fetchHealth: async ({ url }) => {
   const response = await fetch(url);
   const body = await response.json().catch(() => { /* Non-JSON replies fail the readiness check below. */ return undefined; });
   if (!healthyBody({ status: response.status, body })) throw new Error(`${url} returned ${response.status}`);
   return body;
  },
  fetchTitle: async ({ debugPort, title, origin }) => {
   const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
   if (!response.ok) throw new Error(`Debugger returned ${response.status}`);
   const matched = windowTitleFromTargets({ targets: await response.json(), title, origin });
   if (!matched) throw new Error(`No "${title}" window at ${origin}`);
   return matched;
  },
  now: () => Date.now(),
  sleep: ({ ms }) => new Promise(resolveSleep => setTimeout(resolveSleep, ms)),
  remove: ({ path }) => removeDirectory(path, { recursive: true, force: true,
   ...(platform === 'win32' ? { maxRetries: 12, retryDelay: 250 } : {}) }),
  dumpLogs: ({ home, app }) => dumpLogs({ home, app }),
 };
}

/** Install, launch, verify and always clean up. Failures propagate after cleanup.
 * @example await smokeInstaller({ options, effects: nativeEffects() });
 * @complexity O(steps) with two bounded readiness loops; no unbounded waiting.
 */
export async function smokeInstaller({ options, effects }) {
 const installDir = effects.tempDir({ prefix: 'om-smoke-install-' });
 const home = effects.tempDir({ prefix: 'om-smoke-home-' });
 const origin = `http://127.0.0.1:${options.port}`;
 let app;
 let probeFailed = false;
 try {
  const installed = effects.install({ installer: options.installer, installDir, tempDir: effects.tempDir });
  const debugPort = await effects.freePort();
  app = effects.launch({ executable: installed.executable, home, debugPort });
  await retryUntil({ attempt: () => effects.fetchHealth({ url: healthUrl({ port: options.port }) }), timeoutMs: options.timeoutMs, now: effects.now, sleep: effects.sleep });
  const title = await retryUntil({ attempt: () => effects.fetchTitle({ debugPort, title: options.title, origin }), timeoutMs: options.timeoutMs, now: effects.now, sleep: effects.sleep });
  return { app: installed.app, title };
 } catch (error) {
  probeFailed = true;
  effects.dumpLogs?.({ home, app });
  throw error;
 } finally {
  await cleanupSmoke({ effects, app, paths: [installDir, home], probeFailed });
 }
}

/** Attempt both directory removals even when a previous cleanup effect fails. */
async function cleanupSmoke({ effects, app, paths, probeFailed }) {
 const failures = [];
 try { await effects.stopApp({ app }); }
 catch (error) { failures.push(error); }
 for (const path of paths) {
  try { await effects.remove({ path }); }
  catch (error) { failures.push(error); }
 }
 if (!failures.length) return;
 const error = new AggregateError(failures, failures.map(error => error.message).join('\n'));
 if (!probeFailed) throw error;
 console.error(`Desktop smoke cleanup failed: ${error.message}`);
}

/** On failure, print the app's exit state and the tail of every .log file under the throwaway home. */
function dumpLogs({ home, app }) {
 console.error(`App exitCode=${app?.exitCode} signalCode=${app?.signalCode}`);
 const walk = ({ directory }) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
   const path = join(directory, entry.name);
   if (entry.isDirectory()) walk({ directory: path });
   else if (entry.name.endsWith('.log') && statSync(path).size > 0) console.error(`--- ${path}\n${readFileSync(path, 'utf8').slice(-4000)}`);
  }
 };
 try { walk({ directory: home }); } catch (error) { console.error(`Could not read logs: ${error.message}`); }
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
