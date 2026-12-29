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

/** @param {{ argv: string[] }} required */
export function assertAgyArgs({ argv }) {
  const prefix = argv.slice(0, -1);
  const log = prefix.indexOf('--log-file');
  if (log !== -1) prefix.splice(log, 2);
  // Jini adds --no-server when agy supports it: an embedded language server, inside the same sandbox.
  assert.deepEqual(prefix.filter(arg => arg !== skip && arg !== '--no-server'), ['--output-format', 'stream-json', '--model', model, '-p'],
    'Antigravity did not request the exact model in print mode');
}

function fixtureBridge({ base }) {
  const home = join(base, 'home');
  const profileRoot = join(home, '.gemini');
  const config = join(profileRoot, 'config/mcp_config.json');
  const { HOME, OM_CLI_MCP_PROFILE: profile, OM_CLI_MCP_URL: url, OM_CLI_MCP_TOKEN: token } = process.env;
  // The app gives each chat its own working folder under the fixture's state; older builds ran in home.
  const cwd = realpathSync(process.cwd());
  const ownWorkspace = cwd === home || cwd.startsWith(join(base, 'state/cli-workspaces') + '/');
  assert(realpathSync(HOME) === home && ownWorkspace && realpathSync(config) === config,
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

/** @param {{ argv: string[], profile: string, profileRoot: string }} required */
function fixtureArgs({ argv, profile, profileRoot }) {
  const settings = {
    // Strict prompts even when the exact MCP allow rule matches. Print mode cannot answer.
    toolPermission: 'request-review', allowNonWorkspaceAccess: false,
    permissions: { allow: ['mcp(' + profile + '/*)'],
      deny: ['command(*)', 'unsandboxed(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)'] },
  };
  const safe = argv.slice(0, -1).filter(value => value !== skip);
  return ['--gemini_dir', profileRoot, '--app_data_dir', 'antigravity-cli', '--sandbox',
    '--disable-slash-commands', '--settings', JSON.stringify(settings), ...safe, argv.at(-1)];
}

function processPolicy({ binary, host }) {
  const literal = ({ path }) => '(literal ' + JSON.stringify(realpathSync(path)) + ')';
  const executables = [binary, process.execPath, '/usr/bin/security', '/usr/sbin/scutil'];
  const literals = [];
  for (const path of executables) literals.push(literal({ path }));
  return '(version 1) (allow default)' +
    ' (deny file-read* file-write* (subpath ' + JSON.stringify(join(host, '.gemini')) + '))' +
    ' (deny file-write* (subpath ' + JSON.stringify(host) + '))' +
    ' (deny process-exec) (allow process-exec ' +
    literals.join(' ') + ')';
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
  let wire = '';
  child.stdout.on('data', chunk => { wire = (wire + chunk).slice(-65536); output = (output + chunk).slice(-8192); process.stdout.write(chunk); });
  child.stderr.on('data', chunk => { output = (output + chunk).slice(-8192); process.stderr.write(chunk); });
  process.once('SIGTERM', () => child.kill('SIGTERM'));
  process.once('SIGINT', () => child.kill('SIGINT'));
  child.once('error', () => { output = 'spawn failed'; });
  child.once('close', code => recordNativeOutcome({ base, output, wire, status: code ?? 1, original }));
}

function recordNativeOutcome({ base, output, wire, status, original }) {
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
  const frames = nativeFrames({ wire });
  const terminal = frames.findLast(({ event }) => event === 'result')?.result;
  const message = terminal?.error ?? '';
  const nativeError = [
    ['mcp', /mcp|tool server/i], ['permission', /permission|not permitted|denied/i],
    ['credentials', /auth|sign.in/i], ['timeout', /deadline|timeout/i],
    ['invalid argument', /invalid|unsupported/i], ['service', /rpc|server|503|502/i],
    ['bridge socket', /socket|connect|econn/i], ['sandbox', /sandbox|sandbox-exec/i],
    ['missing executable or file', /no such file|not found/i],
  ].filter(([, pattern]) => pattern.test(message)).map(([name]) => name);
  launches.at(-1).nativeOutcome = { status, categories, frames: frames.slice(0, 25).map(frameShape), terminal: terminal ? {
    ok: terminal.status === 'SUCCESS', hasText: !!terminal.response, reasonError: terminal.finished_reason === 'error',
    nativeError, hasError: !!message, usage: tokenCounts({ frame: terminal }),
    // Only a single constant known-safe diagnostic label is kept. No raw prompt, URL or credentials.
    operationFailed: /operation not permitted|permission denied/i.test(message),
  } : null };
  writeFileSync(receipt, launches.map(value => JSON.stringify(value)).join('\n') + '\n', { mode: 0o600 });
  process.exitCode = status;
}


function nativeFrames({ wire }) {
  const frames = [];
  for (const line of wire.trim().split('\n')) {
    try {
      const frame = JSON.parse(line);
      if (frame && typeof frame === 'object') frames.push(frame);
    } catch { /* A bounded tail can start in a partial frame. */ }
  }
  return frames;
}

function safeKeys({ value }) {
  if (!value || typeof value !== 'object') return [];
  return Object.keys(value).filter(key => /^[a-z][a-z_]{1,36}$/.test(key)).slice(0, 28);
}

function safeEnum({ value }) {
  return typeof value === 'string' && /^[a-zA-Z_]{1,34}$/.test(value) ? value : undefined;
}

function tokenCounts({ frame }) {
  const { total_tokens: total, input_tokens: input, output_tokens: output, thinking_tokens: thinking } = frame.usage ?? {};
  return { total: Number(total) || 0, input: Number(input) || 0, output: Number(output) || 0, thinking: Number(thinking) || 0 };
}

function frameShape({ event, step_update: step, result, ...frame }) {
  return { event: safeEnum({ value: event }), keys: safeKeys({ value: frame }), step: step ? {
    kind: safeEnum({ value: step.step_type }), state: safeEnum({ value: step.state }), keys: safeKeys({ value: step }),
    deltaLength: typeof step.text_delta === 'string' ? step.text_delta.length : 0, tool: toolShape({ step }),
  } : undefined, resultKeys: result ? safeKeys({ value: result }) : undefined };
}


function toolShape({ step }) {
  if (step.step_type !== 'tool') return undefined;
  const info = step.tool_info ?? {};
  const name = info.name ?? step.tool_name;
  const error = typeof info.error === 'string' ? info.error : info.error?.message ?? '';
  const native = /^(?:run_command|read_file|view_file|list_dir|grep_search|find_by_name|search_web|read_url_content|browser_subagent|notify_user|task_boundary|write_to_file|replace_file_content)$/i;
  return { keys: safeKeys({ value: info }), name: typeof name === 'string' && native.test(name) ? name : undefined,
    mcp: typeof name === 'string' && /mcp|search_tools|execute_(?:readonly_)?delegated_tool|describe_tool/i.test(name),
    om: typeof name === 'string' && /search_tools|execute_(?:readonly_)?delegated_tool|describe_tool|assistant_render_ui/i.test(name),
    refused: /not allowed|denied|permission|blocked|sandbox/i.test(error),
    unavailable: /not found|unavailable|unknown tool|no such/i.test(error), error: !!error,
  };
}
