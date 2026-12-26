import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { constants, openSync, closeSync } from 'node:fs';
import { access, chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { assertWithinClocks } from './budget.mjs';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const desktopPort = 43120;
export const ownerSetupTimeoutMs = 90_000;

/** Pass only a validated executable to the isolated browser environment. */
async function chromiumPath({ host }) {
  const override = host.OM_E2E_CHROMIUM ?? host.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (override === undefined) return undefined;
  assert(isAbsolute(override) && (await stat(override)).isFile(), 'Chromium override must be an absolute executable path');
  await access(override, constants.X_OK);
  return override;
}

export async function scratch({ host = process.env } = {}) {
  const chromium = await chromiumPath({ host });
  const base = await mkdtemp(join(await realpath(tmpdir()), 'om-e2e-'));
  try {
    const env = Object.fromEntries(['USER', 'LANG', 'LC_ALL', 'LC_CTYPE', 'DISPLAY', 'XAUTHORITY']
      .filter(key => host[key]).map(key => [key, host[key]]));
    if (chromium !== undefined) env.OM_E2E_CHROMIUM = chromium;
    // System tools and this Node only, as on a fresh CI runner: the owner's own CLIs (claude, codex,
    // hermes...) are not discovered, so none of them bootstraps detached helpers into the scratch home.
    const bin = join(base, 'bin');
    await mkdir(bin, { mode: 0o700 });
    await symlink(process.execPath, join(bin, 'node'));
    env.PATH = [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter);
    const dirs = {
      HOME: 'home', XDG_CONFIG_HOME: 'config', XDG_DATA_HOME: 'data', XDG_CACHE_HOME: 'cache',
      XDG_RUNTIME_DIR: 'runtime', CLAUDE_CONFIG_DIR: 'claude', CODEX_HOME: 'codex',
      TMPDIR: 'tmp', OM_STATE_ROOT: 'state',
    };
    for (const [key, dir] of Object.entries(dirs)) {
      env[key] = join(base, dir);
      await mkdir(env[key], { mode: 0o700 });
      assert.equal(await realpath(env[key]), env[key], 'Scratch path resolved outside its directory');
    }
    Object.assign(env, {
      TZ: 'UTC', OM_TIMEZONE: 'UTC', OM_MODE: 'local-sandbox', OM_HOST: '127.0.0.1',
      OM_PORT: '0', OM_CAMPAIGN_WRITES: 'paused', OM_NODE_EXECUTABLE: process.execPath,
      OM_SERVER_ENTRY: join(root, 'development/e2e/server.mjs'),
    });
    return { base, env, state: env.OM_STATE_ROOT, log: join(base, 'server.log'), remove: () => removeTree({ path: base }) };
  } catch (error) {
    await removeTree({ path: base });
    throw error;
  }
}

export function loopback({ address, port }) {
  const url = new URL(address);
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port, 'Expected loopback URL');
  assert(!url.username && !url.password && (!port || Number(url.port) === port), 'Unexpected loopback authority');
  return url;
}

export async function until({ check, label, timeout = 15_000 }) {
  const end = performance.now() + timeout;
  while (performance.now() < end) {
    assertWithinClocks();
    const result = await check();
    if (result) return result;
    await pause(100);
  }
  throw new Error('Timed out waiting for ' + label);
}

// stdout may be piped for readiness; stderr always appends to the scratch log when one is given.
export function ownedChild({ executable, args, cwd, env, stdout = 'ignore', log }) {
  const stderr = log ? openSync(log, 'a', 0o600) : 'ignore';
  const child = spawn(executable, args, { cwd, env, stdio: ['ignore', stdout, stderr], detached: true });
  if (typeof stderr === 'number') closeSync(stderr);
  const exited = new Promise(resolveExit => {
    child.once('error', () => resolveExit({ code: null }));
    child.once('exit', () => resolveExit({ code: child.exitCode, signal: child.signalCode }));
  });
  return { child, exited, stop: () => stopGroup({ child, exited }) };
}

/** The last lines a child wrote to its scratch log, for failure messages. */
export async function logTail({ path, lines = 12 }) {
  const text = await readFile(path, 'utf8').catch(() => { /* The child can fail before opening its log. The caller still reports the failure. */ return ''; });
  return text.trim().split('\n').slice(-lines).join('\n');
}

function signalGroup({ child, signal }) {
  if (!child.pid) return;
  try { process.kill(-child.pid, signal); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
}

async function stopGroup({ child, exited }) {
  signalGroup({ child, signal: 'SIGTERM' });
  const timeout = AbortSignal.timeout(8_000);
  const done = await Promise.race([exited, once(timeout, 'abort').then(() => null)]);
  signalGroup({ child, signal: 'SIGKILL' });
  return done ?? await exited;
}

export async function requireFreePort({ port }) {
  const probe = createServer();
  await new Promise((ready, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', ready);
  });
  await new Promise((done, reject) => probe.close(error => error ? reject(error) : done()));
}

export function paths({ state }) {
  assert(/^om-e2e-/.test(resolve(state, '..').split('/').at(-1)) && resolve(state) === state && state.endsWith('/state'),
    'Server requires a harness state directory');
  return { config: join(state, 'e2e-config.json'), db: join(state, 'om.sqlite'), owner: join(state, 'owner.json'),
    witness: join(state, 'e2e-server.json'), capture: join(state, 'e2e-model.jsonl'), faults: join(state, 'e2e-faults.jsonl') };
}

export async function rotateState({ base, state, log }) {
  paths({ state });
  assert(state === join(base, 'state') && await realpath(state) === state, 'Reset requires the original scratch state');
  const previous = join(base, 'previous-state');
  await rename(state, previous);
  await mkdir(state, { mode: 0o700 });
  await removeTree({ path: previous });
  await rm(log, { force: true });
}

// Infrastructure failures keep their cause: the report redacts secrets, never the reason.
export function infra({ message, cause }) {
  const reason = cause === undefined ? '' : ': ' + String(cause?.message ?? cause);
  return Object.assign(new Error(message + reason, { cause }), { infrastructure: true });
}

// OM installs add-on packages read-only; make the scratch tree writable before deleting it.
async function removeTree({ path }) {
  const entries = await readdir(path, { recursive: true }).catch(() => { /* A missing output directory has no entries to harden. */ return []; });
  await Promise.all([path, ...entries.map(entry => join(path, entry))].map(item => allowRemoval({ path: item })));
  await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

async function allowRemoval({ path }) {
  const info = await lstat(path).catch(() => { /* The child may disappear during cleanup. */ return undefined; });
  if (info?.isDirectory()) await chmod(path, 0o700).catch(() => { /* A directory may disappear before cleanup reaches chmod. */ return undefined; });
}
