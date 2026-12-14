import { spawnSync } from 'node:child_process';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { scratch } from '../e2e/environment.mjs';
import { cliSelection } from '../e2e/cli-runtimes.mjs';

const lock = new URL('../e2e/cli-lock.mjs', import.meta.url).href;
const { model, effort } = cliSelection({ runtime: 'codex' });
const refusal = { refused: 'Staged Codex config did not contain only the harness MCP server' };
const mcp = `[mcp_servers.jini]
url = "http://127.0.0.1:39999/mcp"
tool_timeout_sec = 400
default_tools_approval_mode = "approve"
[mcp_servers.jini.http_headers]
Authorization = "Bearer ${'a'.repeat(64)}"
`;

async function launch({ settings, extraServer = '' }) {
  const isolated = await scratch();
  const { base, state, env } = isolated;
  try {
    const store = join(state, 'codex-state');
    const sqlite = join(store, 'sqlite');
    const home = join(store, 'jini-codex-home-fixture');
    await mkdir(home, { recursive: true });
    await writeFile(join(env.CODEX_HOME, 'auth.json'), '{}');
    await symlink(join(env.CODEX_HOME, 'auth.json'), join(home, 'auth.json'));
    for (const name of ['sessions', 'archived_sessions']) {
      await mkdir(join(store, name));
      await symlink(join(store, name), join(home, name));
    }
    await writeFile(join(home, 'config.toml'), 'sqlite_home = ' + JSON.stringify(sqlite) + '\n' + settings + '\n' + mcp + extraServer);
    const source = `import { launchCodex } from ${JSON.stringify(lock)};
      process.argv.splice(1, 0, 'fixture-codex');
      launchCodex(${JSON.stringify({ binary: '/usr/bin/true', base, codexHome: env.CODEX_HOME })});`;
    const argv = ['exec', '--model', model, '-c', 'model_reasoning_effort="' + effort + '"',
      '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"', '-c', 'features.shell_tool=false',
      '-c', 'features.unified_exec=false', '-c', 'features.code_mode=false', '-c', 'features.plugins=false',
      '-c', 'features.apps=false', '-c', 'features.skill_mcp_dependency_install=false', '-c', 'web_search="disabled"',
      '-c', 'sqlite_home=' + JSON.stringify(sqlite)];
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, '--', ...argv],
      { env: { ...env, CODEX_HOME: home }, encoding: 'utf8', timeout: 5_000 });
    const receipt = JSON.parse(await readFile(join(state, 'e2e-cli-lock.jsonl'), 'utf8'));
    return { status: child.status, receipt };
  } finally {
    await isolated.remove();
  }
}

it('launches with the isolated Codex home and the legacy skills gate set to false in TOML', async () => {
  expect(await launch({ settings: 'features.skills = false' })).toEqual({
    status: 0, receipt: { mcp: 'jini HTTP only', origin: 'http://127.0.0.1:39999' },
  });
});

it.each(['unknown_key = false', 'features.skills = true', 'features.skills = "false"',
  'features = [{ skills = false }]', 'features = { skills = false, shell_tool = true }'])(
  'refuses a staged home with %s', async settings => {
    expect(await launch({ settings })).toEqual({ status: 1, receipt: refusal });
  },
);

it('refuses a second MCP server even with otherwise valid staged settings', async () => {
  expect(await launch({ settings: 'features.skills = false', extraServer: `
[mcp_servers.extra]
url = "http://127.0.0.1:39998/mcp"
` })).toEqual({ status: 1, receipt: refusal });
});
