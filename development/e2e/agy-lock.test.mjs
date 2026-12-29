import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertAgyArgs } from './agy-lock.mjs';
import { cliSelection } from './cli-runtimes.mjs';

const { model } = cliSelection({ runtime: 'gemini' });
const launch = ['--output-format', 'stream-json', '--model', model, '-p', 'Fixture prompt'];

test('Gemini launch guard accepts the embedded server flag and legacy launch', () => {
  assert.doesNotThrow(() => assertAgyArgs({ argv: launch }));
  const argv = ['--no-server', '--log-file', '/fixture/agy.log', ...launch];
  assert.doesNotThrow(() => assertAgyArgs({ argv }));
});

test('Gemini launch guard still rejects a different model or unexpected option', () => {
  assert.throws(() => assertAgyArgs({ argv: ['--no-server', ...launch.map(arg => arg === model ? 'other-model' : arg)] }));
  assert.throws(() => assertAgyArgs({ argv: ['--no-server', '--unknown-option', ...launch] }));
});


function verifyWorkspace({ base, cwd, home, profile }) {
  const guard = new URL('./agy-lock.mjs', import.meta.url).href;
  // Deliberately absent executable. Reaching the native policy stage proves the registry and cwd
  // passed, without starting sandbox-exec, agy, or any provider request.
  const code = 'import { launchAgy } from ' + JSON.stringify(guard) + ';' +
    'launchAgy(' + JSON.stringify({ base, host: home, binary: join(base, 'absent-agy') }) + ');';
  const entry = spawnSync(process.execPath, ['--input-type=module', '-e', code, '--', 'fixture', '--no-server', ...launch], {
    cwd, env: { HOME: home, OM_CLI_MCP_PROFILE: profile, OM_CLI_MCP_URL: 'http://127.0.0.1:43121/mcp',
      OM_CLI_MCP_TOKEN: 'a'.repeat(64) }, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(entry.status, 1, entry.stderr);
  const log = readFileSync(join(base, 'state/e2e-cli-lock.jsonl'), 'utf8');
  return JSON.parse(log.trim().split('\n').at(-1) ?? '{}').refused;
}

test('Gemini guard accepts the per-chat workspace and refuses a sibling directory', () => {
  const base = mkdtempSync(join(realpathSync(tmpdir()), 'om-agy-guard-'));
  try {
    const home = join(base, 'home');
    const config = join(home, '.gemini', 'config');
    const cwd = join(base, 'state', 'cli-workspaces', 'chat');
    const sibling = join(base, 'state', 'cli-workspaces-other', 'chat');
    for (const dir of [config, cwd, sibling]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const profile = 'om-' + 'a'.repeat(24);
    const entry = fileURLToPath(new URL('../../apps/agent/dist/composition/cli-stdio-entry.js', import.meta.url));
    writeFileSync(join(config, 'mcp_config.json'), JSON.stringify({ mcpServers: { [profile]: { command: process.execPath, args: [entry, profile] } } }), { mode: 0o600 });
    assert.equal(verifyWorkspace({ base, cwd, home, profile }), 'Antigravity could not verify native process sandbox');
    assert.equal(verifyWorkspace({ base, cwd: sibling, home, profile }), 'Antigravity could not verify run-scoped connector registration');
  } finally { rmSync(base, { recursive: true, force: true }); }
});
