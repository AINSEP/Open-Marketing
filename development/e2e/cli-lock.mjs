import assert from 'node:assert/strict';
import { appendFileSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { basename, join, sep } from 'node:path';
import { loopback } from './environment.mjs';

import { cliSelection } from './cli-runtimes.mjs';

const { model: cliModel, effort: cliEffort } = cliSelection({ runtime: 'codex' });
const locked = ['sandbox_mode="read-only"', 'approval_policy="never"', 'features.shell_tool=false',
  'features.unified_exec=false', 'features.code_mode=false', 'features.plugins=false', 'features.apps=false',
  'features.skill_mcp_dependency_install=false', 'web_search="disabled"'];

/** @param {{ argv: string[] }} required */
export function assertCliArgs({ argv }) {
  for (const value of locked) assert(argv.includes(value), 'Missing restricted Codex option ' + value);
  assert.equal(argv[argv.indexOf('--model') + 1], cliModel, 'Actual Codex model differs');
  assert(argv.includes('model_reasoning_effort="' + cliEffort + '"'), 'Actual Codex effort differs');
  assert(!argv.some(arg => /^--(?:chrome|enable|oss|profile|remote|dangerously|add-dir)|^mcp_servers\./.test(arg)),
    'Codex argv introduces an external tool or profile');
}

function verifyMcp({ base, argv, codexHome }) {
  const home = realpathSync(process.env.CODEX_HOME);
  assert(basename(home).startsWith('jini-codex-home-'), 'Codex did not stage a per-run home');
  assert.equal(realpathSync(join(home, 'auth.json')), realpathSync(join(codexHome, 'auth.json')), 'Codex did not use the existing sign-in');
  const store = join(base, 'state', 'codex-state');
  assert(sqliteRootInside({ argv, store }), 'Unexpected Codex SQLite root');
  for (const name of ['sessions', 'archived_sessions'])
    assert(realpathSync(join(home, name)) === join(store, name), 'Codex sessions escaped the harness');
  assert(readdirSync(home).every(name => ['auth.json', 'sessions', 'archived_sessions', 'config.toml'].includes(name)),
    'Unexpected settings, skills or plugins in the staged Codex home');
  assert(!process.env.OPENAI_API_KEY, 'Codex inherited an API key');
  const config = readFileSync(join(home, 'config.toml'), 'utf8');
  const target = loopback({ address: stagedEndpoint({ config, store }) });
  assert(target.port !== '43120' && target.pathname === '/mcp' && !target.search && !target.hash, 'Codex MCP cannot reach the owner app');
  appendFileSync(join(base, 'state', 'e2e-cli-lock.jsonl'), JSON.stringify({ mcp: 'jini HTTP only', origin: target.origin }) + '\n', { mode: 0o600 });
}

/** Jini chooses where in argv the override goes and which folder in the store holds the index; the harness only
 * requires exactly one `-c sqlite_home=` override, and it must point inside the run's own store. */
function sqliteRootInside({ argv, store }) {
  const mentions = [];
  const overrides = [];
  for (const [index, arg] of argv.entries()) {
    if (!arg.startsWith('sqlite_home=')) continue;
    mentions.push(arg);
    if (argv[index - 1] === '-c') overrides.push(arg);
  }
  if (overrides.length !== 1 || mentions.length !== 1) return false;
  let root;
  try { root = JSON.parse(overrides[0].slice('sqlite_home='.length)); } catch { /* Malformed lock metadata cannot prove ownership. */ return false; }
  return insideStore({ root, store });
}

function insideStore({ root, store }) {
  return typeof root === 'string' && (root === store || root.startsWith(store + sep)) && !root.split(sep).includes('..');
}

/** The restricted Jini home can carry its index root, file auth and the legacy skills gate. */
function storeKeysOnly({ staged, store }) {
  const extra = Object.keys(staged).filter(key => key !== 'mcp_servers');
  return extra.every(key => (key === 'sqlite_home' && insideStore({ root: staged.sqlite_home, store })) ||
    (key === 'cli_auth_credentials_store' && staged.cli_auth_credentials_store === 'file') ||
    (key === 'features' && legacySkillsOff({ features: staged.features })));
}

function legacySkillsOff({ features }) {
  return features !== null && typeof features === 'object' && !Array.isArray(features) &&
    Object.keys(features).length === 1 && features.skills === false;
}

function stagedEndpoint({ config, store }) {
  // Use the same TOML parser as the installed Jini Codex isolation check.
  const runtime = new URL('../../apps/agent/node_modules/@jini-ai/agent-runtime/package.json', import.meta.url);
  const { parse } = createRequire(realpathSync(fileURLToPath(runtime)))('smol-toml');
  let staged;
  try { staged = parse(config); } catch { throw new Error('Staged MCP config could not be parsed'); }
  const servers = staged.mcp_servers ?? {};
  const jini = servers.jini ?? {};
  const headers = jini.http_headers ?? {};
  assert(storeKeysOnly({ staged, store }) && Object.keys(servers).length === 1 && typeof jini.url === 'string',
    'Staged Codex config did not contain only the harness MCP server');
  assert(Object.keys(jini).every(key => ['url', 'tool_timeout_sec', 'default_tools_approval_mode', 'http_headers', 'required'].includes(key)),
    'Unexpected harness MCP server fields: ' + Object.keys(jini).join(', '));
  assert(Object.keys(headers).length === 1 && Object.entries(headers).some(([key, value]) =>
    key.toLowerCase() === 'authorization' && /^Bearer [a-f0-9]{64}$/.test(value)), 'Harness MCP authorization was not run-scoped');
  return jini.url;
}

export function launchCodex({ binary, base, codexHome }) {
  const argv = process.argv.slice(2);
  const prefix = argv[0] === '-c' && argv[1]?.startsWith('sqlite_home=') ? 2 : 0;
  if (argv[prefix] === 'exec' && !argv.includes('--help')) {
    try {
      assertCliArgs({ argv });
      verifyMcp({ base, argv, codexHome });
    } catch (error) {
      appendFileSync(join(base, 'state', 'e2e-cli-lock.jsonl'), JSON.stringify({ refused: error.message.slice(0, 150) }) + '\n', { mode: 0o600 });
      throw error;
    }
  } else {
    assert(argv.includes('--help') || argv.includes('--version') || ['debug models', 'login status'].includes(argv.join(' ')),
      'Unexpected Codex discovery command');
  }
  process.execve(binary, [binary, ...argv], process.env);
}
