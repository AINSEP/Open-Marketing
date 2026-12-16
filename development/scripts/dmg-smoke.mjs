#!/usr/bin/env node
/** Install-and-launch smoke test for a packaged desktop DMG. macOS only.
 * Mounts the image read-only, copies the app out, launches it with a throwaway
 * home and a loopback debugging port, then checks the Studio window title and
 * the local server health endpoint. Always stops the app and detaches the image.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const appName = 'Open Marketing';
const defaultPort = 43120;
const defaultTimeoutMs = 120_000;
const retryIntervalMs = 1000;

/** CLI boundary: validate the DMG path, health port, window title and deadline.
 * @example parseSmokeOptions({ args: ['--dmg', 'Open-Marketing-arm64.dmg'] });
 * @complexity O(1) argument parsing.
 */
export function parseSmokeOptions({ args }) {
 const { values } = parseArgs({ args, options: {
  dmg: { type: 'string' }, port: { type: 'string' }, title: { type: 'string' }, timeout: { type: 'string' },
 }, strict: true });
 if (!values.dmg) throw new Error('Usage: node development/scripts/dmg-smoke.mjs --dmg <Open-Marketing-arch.dmg> [--port 43120] [--title "Open Marketing"] [--timeout 120000]');
 return {
  dmg: resolve(values.dmg),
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

/** Match the Studio page target by document title and origin; the host never
 * overrides the BrowserWindow title, so the document title is the window title.
 */
export function windowTitleFromTargets({ targets, title, origin }) {
 if (!Array.isArray(targets)) return undefined;
 const page = targets.find(target => target?.type === 'page' && target.title?.trim() === title && (!origin || target.url?.startsWith(origin)));
 return page?.title;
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
  await sleep(intervalMs);
 }
}

/** One native effect object for the real macOS run; every step is replaceable in tests.
 * @complexity O(1) state; commands and probes are bounded by the smoke deadline.
 */
export function nativeEffects({ platform = process.platform } = {}) {
 if (platform !== 'darwin') throw new Error('The DMG smoke test requires macOS.');
 return {
  tempDir: ({ prefix }) => mkdtempSync(join(tmpdir(), prefix)),
  freePort,
  attach: ({ dmg, mountPoint }) => runCommand({ command: 'hdiutil', args: ['attach', '-nobrowse', '-readonly', '-mountpoint', mountPoint, dmg] }),
  detach: ({ mountPoint }) => runCommand({ command: 'hdiutil', args: ['detach', mountPoint], optional: true }),
  copy: ({ from, to }) => runCommand({ command: 'ditto', args: [from, to] }),
  clearQuarantine: ({ path }) => runCommand({ command: 'xattr', args: ['-dr', 'com.apple.quarantine', path], optional: true }),
  launch: ({ executable, home, debugPort }) => spawn(executable, [`--remote-debugging-port=${debugPort}`], {
   env: { ...process.env, HOME: home }, stdio: ['ignore', 'inherit', 'inherit'],
  }),
  stopApp: ({ app }) => stopApp({ app }),
  fetchHealth: async ({ url }) => {
   const response = await fetch(url);
   const body = await response.json().catch(() => undefined);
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
  sleep: ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms)),
  remove: ({ path }) => rmSync(path, { recursive: true, force: true }),
 };
}

/** Mount, install, launch, verify and always clean up. Failures propagate after cleanup.
 * @example await smokeDmg({ options, effects: nativeEffects() });
 * @complexity O(steps) with two bounded readiness loops; no unbounded waiting.
 */
export async function smokeDmg({ options, effects }) {
 const mountPoint = effects.tempDir({ prefix: 'om-dmg-mount-' });
 const installDir = effects.tempDir({ prefix: 'om-dmg-install-' });
 const home = effects.tempDir({ prefix: 'om-dmg-home-' });
 const appPath = join(installDir, `${appName}.app`);
 const origin = `http://127.0.0.1:${options.port}`;
 let app;
 try {
  effects.attach({ dmg: options.dmg, mountPoint });
  effects.copy({ from: join(mountPoint, `${appName}.app`), to: appPath });
  effects.clearQuarantine({ path: appPath });
  const debugPort = await effects.freePort();
  app = effects.launch({ executable: join(appPath, 'Contents', 'MacOS', appName), home, debugPort });
  await retryUntil({ attempt: () => effects.fetchHealth({ url: healthUrl({ port: options.port }) }), timeoutMs: options.timeoutMs, now: effects.now, sleep: effects.sleep });
  const title = await retryUntil({ attempt: () => effects.fetchTitle({ debugPort, title: options.title, origin }), timeoutMs: options.timeoutMs, now: effects.now, sleep: effects.sleep });
  return { app: appPath, title };
 } finally {
  try { await effects.stopApp({ app }); }
  finally {
   effects.detach({ mountPoint });
   for (const path of [mountPoint, installDir, home]) effects.remove({ path });
  }
 }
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
function runCommand({ command, args, optional = false }) {
 const result = spawnSync(command, args, { encoding: 'utf8', timeout: 120_000 });
 if (result.status !== 0 && !optional) throw new Error(`${command} ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').trim()}`);
 return result.stdout;
}

/** Ask the app to drain, then force it only after the bounded grace period. */
async function stopApp({ app }) {
 if (!app || app.exitCode !== null || app.signalCode !== null) return;
 app.kill('SIGTERM');
 if (await waitForExit({ app, timeoutMs: 20_000 })) return;
 app.kill('SIGKILL');
 await waitForExit({ app, timeoutMs: 5000 });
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
 const result = await smokeDmg({ options, effects: nativeEffects({}) });
 console.log(`DMG smoke test passed: ${result.app} (title "${result.title}", health port ${options.port})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
 try { await main({ args: process.argv.slice(2) }); }
 catch (error) { console.error(`DMG smoke test failed: ${error.message}`); process.exitCode = 1; }
}
