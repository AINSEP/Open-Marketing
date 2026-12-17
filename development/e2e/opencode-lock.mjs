import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { cliSelection } from './cli-runtimes.mjs';
import { desktopPort, loopback } from './environment.mjs';

const { model } = cliSelection({ runtime: 'opencode' });
const skip = '--dangerously-skip-permissions';
const sandboxExec = '/usr/bin/sandbox-exec';

/** Every discovery probe and run gets the same private profile. SUBQ_API_KEY stays inherited and is never read.
 * Only the run-scoped connector config and the project-config switch survive from OPENCODE_*; a host config path would load host MCP. */
const keptOpencodeEnv = new Set(['OPENCODE_CONFIG_CONTENT', 'OPENCODE_DISABLE_PROJECT_CONFIG']);
function privateEnv({ base, host }) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('OPENCODE_') || keptOpencodeEnv.has(key)));
  const env = {
    ...inherited,
    // Jini's run executor does not set this (only its detection path does); see shared-lessons inbox 2026-12-17.
    OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
    HOME: join(base, 'home'),
    XDG_CONFIG_HOME: join(base, 'opencode-xdg/config'),
    XDG_DATA_HOME: join(base, 'opencode-xdg/data'),
    XDG_STATE_HOME: join(base, 'opencode-xdg/state'),
    XDG_CACHE_HOME: join(base, 'opencode-xdg/cache'),
  };
  const directory = join(env.XDG_CACHE_HOME, 'opencode');
  const source = join(host, '.cache/opencode/models.json');
  if (!existsSync(join(directory, 'models.json')) && existsSync(source)) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    copyFileSync(source, join(directory, 'models.json'));
  }
  return env;
}

/** @param {{ argv: string[] }} required */
export function assertOpencodeArgs({ argv }) {
  const rest = [...argv];
  assert.deepEqual(rest.splice(0, 3), ['run', '--format', 'json'], 'OpenCode did not request the JSON run stream');
  if (rest[0] === skip) rest.shift();
  if (rest[0] === '-s') {
    rest.shift();
    assert.ok(rest.shift()?.length, 'OpenCode session id must be non-empty');
  }
  assert.deepEqual(rest, ['-m', model], 'OpenCode did not request the exact model with no other arguments');
}

/** Assert only on `.mcp`; Jini also puts `instructions` in the same content. */
function fixtureMcp({ env }) {
  assert(env.OPENCODE_DISABLE_PROJECT_CONFIG, 'OpenCode must ignore the project config');
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
  const entries = Object.entries(config.mcp ?? {});
  assert.equal(entries.length, 1, 'OpenCode registry must contain only the fixture connector');
  const [, entry] = entries[0];
  assert.equal(entry.type, 'remote', 'OpenCode connector must be a remote MCP entry');
  const endpoint = loopback({ address: entry.url });
  assert(Number(endpoint.port) !== desktopPort && endpoint.pathname === '/mcp',
    'OpenCode bridge is not the isolated MCP listener');
  config.permission = { ...config.permission, bash: 'deny', edit: 'deny', write: 'deny', external_directory: 'deny', webfetch: 'deny', websearch: 'deny' };
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
}

function processPolicy({ host }) {
  const root = realpathSync(host);
  return '(version 1) (allow default)' +
    ' (deny file-write* (subpath ' + JSON.stringify(root) + '))' +
    ' (deny file-read* (subpath ' + JSON.stringify(join(root, '.config/opencode')) + '))' +
    ' (deny file-read* (subpath ' + JSON.stringify(join(root, '.local/share/opencode')) + '))';
}

export function launchOpencode({ binary, base, host }) {
  const argv = process.argv.slice(2);
  const env = privateEnv({ base, host });
  if (['--version', '--help', 'models', 'run --help'].includes(argv.join(' '))) {
    process.execve(binary, [binary, ...argv], env);
    return;
  }
  const log = join(base, 'state/e2e-cli-lock.jsonl');
  let stage = 'exact model arguments';
  try {
    assertOpencodeArgs({ argv });
    stage = 'run-scoped connector registration';
    fixtureMcp({ env });
    stage = 'native process sandbox';
    // The private HOME/XDG env is the isolation on Linux CI; macOS keeps the Seatbelt policy.
    const policy = existsSync(sandboxExec) ? processPolicy({ host }) : undefined;
    appendFileSync(log, JSON.stringify({ model, mcp: 'fixture http only' }) + '\n', { mode: 0o600 });
    observeNativeProcess({ policy, binary, argv, env, base });
  } catch (error) {
    // Assertion messages are fixed text from this file; they never carry env values.
    const reason = error?.code === 'ERR_ASSERTION' ? String(error.message).split('\n')[0] : error?.name;
    appendFileSync(log, JSON.stringify({ refused: 'OpenCode could not verify ' + stage, reason }) + '\n', { mode: 0o600 });
    throw new Error('OpenCode launch refused by the fixture guard');
  }
}

function observeNativeProcess({ policy, binary, argv, env, base }) {
  const [executable, args] = policy ? [sandboxExec, ['-p', policy, binary, ...argv]] : [binary, argv];
  const child = spawn(executable, args, {
    env: { ...env, TMPDIR: join(base, 'tmp') }, stdio: 'inherit',
  });
  process.once('SIGTERM', () => child.kill('SIGTERM'));
  process.once('SIGINT', () => child.kill('SIGINT'));
  child.once('error', () => { process.exitCode = 1; });
  child.once('close', code => { process.exitCode = code ?? 1; });
}
