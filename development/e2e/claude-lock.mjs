import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { cliSelection } from './cli-runtimes.mjs';
import { loopback } from './environment.mjs';

const { model } = cliSelection({ runtime: 'claude' });
const initProbe = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--no-session-persistence', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}'];

/** @param {{ argv: string[] }} required */
export function assertClaudeArgs({ argv }) {
  for (const flag of ['--strict-mcp-config', '--mcp-config', '--no-chrome', '--disable-slash-commands', '--disallowedTools'])
    assert(argv.includes(flag), 'Missing restricted Claude flag ' + flag);
  assert(argv.includes('--setting-sources') && argv[argv.indexOf('--setting-sources') + 1] === '',
    'Claude did not disable ambient settings');
  assert.equal(argv[argv.indexOf('--model') + 1], model, 'Unexpected Claude model');
  assert(!argv.some(arg => /^(?:(--effort|--chrome|--add-dir|--permission-mode)(=|$)|--(?:allow-)?dangerously-)/.test(arg)),
    'Claude argv introduces an unapproved option');
  const denied = toolArgs({ argv, flag: '--disallowedTools' });
  const allowed = toolArgs({ argv, flag: '--allowedTools' });
  for (const tool of ['Bash', 'Write', 'Edit', 'Agent', 'WebFetch', 'WebSearch'])
    assert(denied.includes(tool), 'Claude did not deny ' + tool);
  assert(allowed.length && allowed.every(tool => tool === 'mcp__jini' || /^mcp__jini__[a-z0-9_-]+$/i.test(tool)), 'Claude allowed a non-fixture tool');
}

/** @param {{ argv: string[], flag: string }} required */
function toolArgs({ argv, flag }) {
  const index = argv.indexOf(flag);
  if (index < 0) return [];
  const next = argv.findIndex((arg, position) => position > index && arg.startsWith('--'));
  return argv.slice(index + 1, next < 0 ? argv.length : next);
}

function scratchConfig({ base }) {
  assert.equal(realpathSync(process.env.HOME), join(base, 'home'), 'Claude HOME escaped the scratch directory');
  const config = realpathSync(process.env.CLAUDE_CONFIG_DIR ?? join(base, 'claude'));
  assert(config === join(base, 'claude') || config.startsWith(join(base, 'tmp', 'jini-claude-config-')),
    'Claude configuration escaped the scratch directory');
  return config;
}

function verifyMcp({ base, argv }) {
  const path = realpathSync(argv[argv.indexOf('--mcp-config') + 1]);
  const directory = dirname(path);
  const stagingRoots = [realpathSync('/tmp'), realpathSync(tmpdir()), join(base, 'tmp')];
  const privateConfig = basename(path) === 'mcp.json' && basename(directory).startsWith('jini-claude-mcp-');
  assert(privateConfig && stagingRoots.some(root => directory.startsWith(root + '/')),
    'Claude MCP staging did not have the expected private directory and file');
  assert(privatePath({ path, mode: 0o600 }) && privatePath({ path: directory, mode: 0o700 }),
    'Claude MCP config is not private');
  const { mcpServers, ...extra } = readConfig({ path });
  const { type, url, headers, ...extraServer } = mcpServers.jini;
  assert(Object.keys(extra).length === 0 && Object.keys(mcpServers).length === 1 && Object.keys(extraServer).length === 0,
    'Claude MCP config contains more than the single Jini bridge');
  const endpoint = loopback({ address: url });
  assert(type === 'http' && endpoint.port !== '43120' && endpoint.pathname === '/mcp' && !endpoint.search && !endpoint.hash,
    'Claude MCP is not the fixture endpoint');
  assert(Object.keys(headers).length === 1 && /^Bearer [a-f0-9]{64}$/.test(headers.Authorization), 'Claude MCP bearer was not run-scoped');
  return { mcp: 'jini HTTP only', origin: endpoint.origin };
}

function privatePath({ path, mode }) {
  const stat = statSync(path);
  return stat.uid === process.getuid() && (stat.mode & 0o777) === mode;
}

function verifyFilesystem({ argv }) {
  const settings = JSON.parse(argv[argv.indexOf('--settings') + 1]);
  assert(settings.permissions?.blockReadsOutsideWorkingDirectories === true &&
    settings.sandbox?.enabled === true && settings.sandbox.failIfUnavailable === true && settings.autoMemoryEnabled === false,
  'Claude did not receive the read boundary and fail-closed sandbox');
}

function readConfig({ path }) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch { throw new Error('Claude MCP config was not valid JSON'); }
}

export function launchClaude({ binary, base, host, claudeHome }) {
  const argv = process.argv.slice(2);
  const log = join(base, 'state', 'e2e-cli-lock.jsonl');
  const config = scratchConfig({ base });
  const args = discoveryArgs({ argv });
  if (!args) verifyClaudeLaunch({ argv, base, log });
  const env = { ...process.env, CLAUDE_CONFIG_DIR: config };
  if (!args || argv.join(' ') === 'auth status') {
    env.HOME = host;
    if (claudeHome) env.CLAUDE_CONFIG_DIR = claudeHome;
    else delete env.CLAUDE_CONFIG_DIR;
  }
  process.execve(binary, [binary, ...(args ?? argv)], env);
}

function verifyClaudeLaunch({ argv, base, log }) {
  try {
    assertClaudeArgs({ argv });
    verifyFilesystem({ argv });
    const witness = { ...verifyMcp({ base, argv }), project: process.cwd().replace(/[^a-zA-Z0-9-]/g, '-') };
    appendFileSync(log, JSON.stringify(witness) + '\n', { mode: 0o600 });
  } catch (error) {
    const refusalLog = argv.includes('--mcp-config') ? log : join(base, 'state/e2e-claude-probe-refusals.jsonl');
    appendFileSync(refusalLog, JSON.stringify({ refused: error.message.slice(0, 150) }) + '\n', { mode: 0o600 });
    throw new Error('Claude launch refused by the fixture guard');
  }
}

function discoveryArgs({ argv }) {
  if (['--version', '-p --help', '--help', 'auth status'].includes(argv.join(' '))) return argv;
  if (JSON.stringify(argv) === JSON.stringify(initProbe)) return [...argv, '--no-chrome', '--setting-sources', ''];
  return undefined;
}
