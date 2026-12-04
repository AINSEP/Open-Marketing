import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const desktopPort = 43120;

export async function scratch({ host = process.env } = {}) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'om-e2e-'));
  try {
    const env = Object.fromEntries(['PATH', 'USER', 'LANG', 'LC_ALL', 'LC_CTYPE', 'DISPLAY', 'XAUTHORITY']
      .filter(key => host[key]).map(key => [key, host[key]]));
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
    return { base, env, state: env.OM_STATE_ROOT, remove: () => rm(base, { recursive: true, force: true }) };
  } catch (error) {
    await rm(base, { recursive: true, force: true });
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
    const result = await check();
    if (result) return result;
    await pause(100);
  }
  throw new Error('Timed out waiting for ' + label);
}

export function ownedChild({ executable, args, cwd, env, stdio = 'ignore' }) {
  const child = spawn(executable, args, { cwd, env, stdio, detached: true });
  const exited = new Promise(resolveExit => {
    child.once('error', () => resolveExit({ code: null }));
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
  return { child, exited, stop: () => stopGroup({ child, exited }) };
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
  if (!done) await exited;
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

export function infra({ message }) {
  return Object.assign(new Error(message), { infrastructure: true });
}
