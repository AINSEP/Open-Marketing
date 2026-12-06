import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliSelection } from './cli-runtimes.mjs';
import { desktopPort, loopback } from './environment.mjs';

const { model } = cliSelection({ runtime: 'gemini' });
const entry = fileURLToPath(new URL('../../apps/agent/dist/composition/cli-stdio-entry.js', import.meta.url));
const skip = '--dangerously-skip-permissions';

export function assertAgyArgs({ argv }) {
  const prefix = argv.slice(0, -1);
  const log = prefix.indexOf('--log-file');
  if (log !== -1) prefix.splice(log, 2);
  assert.deepEqual(prefix.filter(arg => arg !== skip), ['--output-format', 'stream-json', '--model', model, '-p'],
    'Antigravity did not request the exact model in print mode');
}

function fixtureBridge({ base }) {
  const home = join(base, 'home');
  const profileRoot = join(home, '.gemini');
  const config = join(profileRoot, 'config/mcp_config.json');
  const { HOME, OM_CLI_MCP_PROFILE: profile, OM_CLI_MCP_URL: url, OM_CLI_MCP_TOKEN: token } = process.env;
  assert(realpathSync(HOME) === home && realpathSync(process.cwd()) === home && realpathSync(config) === config,
    'Antigravity did not receive the fixture workspace and private registry');
  assert(/^om-[a-f0-9]{24}$/.test(profile) && /^[a-f0-9]{64}$/.test(token), 'Antigravity bridge is not scoped to this run');
  const endpoint = loopback({ address: url });
  assert(Number(endpoint.port) !== desktopPort && endpoint.pathname === '/mcp' && !endpoint.search && !endpoint.hash,
    'Antigravity bridge is not the isolated MCP listener');
  const registry = JSON.parse(readFileSync(config, 'utf8'));
  assert.deepEqual(registry, { mcpServers: { [profile]: { command: process.execPath, args: [entry, profile] } } },
    'Antigravity registry must contain only the fixture connector');
  return { profile, profileRoot, origin: endpoint.origin };
}

function fixtureArgs({ argv, profile, profileRoot }) {
  const settings = {
    toolPermission: 'strict', allowNonWorkspaceAccess: false,
    permissions: { allow: ['mcp(' + profile + '/*)'],
      deny: ['command(*)', 'unsandboxed(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)'] },
  };
  const safe = argv.slice(0, -1).filter(value => value !== skip);
  return ['--gemini_dir', profileRoot, '--app_data_dir', 'antigravity-cli', '--sandbox',
    '--disable-slash-commands', '--settings', JSON.stringify(settings), ...safe, argv.at(-1)];
}

function processPolicy({ binary, host }) {
  const literal = path => '(literal ' + JSON.stringify(realpathSync(path)) + ')';
  return '(version 1) (allow default)' +
    ' (deny file-read* file-write* (subpath ' + JSON.stringify(join(host, '.gemini')) + '))' +
    ' (deny file-write* (subpath ' + JSON.stringify(host) + '))' +
    ' (deny process-exec) (allow process-exec ' +
    [binary, process.execPath, '/usr/bin/security', '/usr/sbin/scutil'].map(literal).join(' ') + ')';
}

export function launchAgy({ binary, base, host }) {
  const argv = process.argv.slice(2);
  if (['--version', '--help', 'models'].includes(argv.join(' '))) {
    process.execve(binary, [binary, ...argv], { ...process.env, HOME: host });
    return;
  }
  const log = join(base, 'state/e2e-cli-lock.jsonl');
  let stage = 'exact model arguments';
  try {
    assertAgyArgs({ argv });
    stage = 'run-scoped connector registration';
    const bridge = fixtureBridge({ base });
    const args = fixtureArgs({ ...bridge, argv });
    stage = 'native process sandbox';
    const policy = processPolicy({ binary, host });
    appendFileSync(log, JSON.stringify({ mcp: 'fixture stdio only', origin: bridge.origin, model }) + '\n', { mode: 0o600 });
    const launcher = '/usr/bin/sandbox-exec';
    observeNativeProcess({ launcher, policy, binary, args, base, host, original: argv });
  } catch {
    appendFileSync(log, JSON.stringify({ refused: 'Antigravity could not verify ' + stage }) + '\n', { mode: 0o600 });
    throw new Error('Antigravity launch refused by the fixture guard');
  }
}

function observeNativeProcess({ launcher, policy, binary, args, base, host, original }) {
  const child = spawn(launcher, ['-p', policy, binary, ...args], {
    env: { ...process.env, HOME: host, TMPDIR: join(base, 'tmp') }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-8192); process.stdout.write(chunk); });
  child.stderr.on('data', chunk => { output = (output + chunk).slice(-8192); process.stderr.write(chunk); });
  process.once('SIGTERM', () => child.kill('SIGTERM'));
  process.once('SIGINT', () => child.kill('SIGINT'));
  child.once('error', () => { output = 'spawn failed'; });
  child.once('close', code => recordNativeOutcome({ base, output, status: code ?? 1, original }));
}

function recordNativeOutcome({ base, output, status, original }) {
  const index = original.indexOf('--log-file');
  const log = index >= 0 ? original[index + 1] : undefined;
  try { if (log && statSync(log).size <= 2_097_152) output += readFileSync(log, 'utf8').slice(-16_384); }
  catch { /* The native process may not create a log. */ }
  const signatures = [
    ['exec denied', /operation not permitted|permission denied|sandbox-exec:/i],
    ['flag rejected', /unknown flag|flag provided but not defined|flags provided but not defined/i],
    ['sandbox initialization', /sandbox.{0,80}(?:error|fail|denied)|(?:error|fail|denied).{0,80}sandbox/i],
    ['authentication requested', /authentication required|not authenticated|visit the URL to log in/i],
    ['quota or rate limit', /quota|rate limit|resource.exhausted/i],
    ['MCP initialization', /mcp.{0,70}(?:error|fail|denied)|(?:error|fail|denied).{0,70}mcp/i],
    ['workspace initialization', /(?:config|workspace|project).{0,70}(?:error|fail|denied)|(?:error|fail|denied).{0,70}(?:config|workspace|project)/i],
    ['spawn failed', /spawn failed/i],
  ];
  const categories = signatures.filter(([, match]) => match.test(output)).map(([label]) => label);
  const receipt = join(base, 'state/e2e-cli-lock.jsonl');
  const launches = readFileSync(receipt, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  launches.at(-1).nativeOutcome = { status, categories };
  writeFileSync(receipt, launches.map(value => JSON.stringify(value)).join('\n') + '\n', { mode: 0o600 });
  process.exitCode = status;
}
