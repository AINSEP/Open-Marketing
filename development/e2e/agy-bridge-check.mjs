import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = await mkdtemp(join(await realpath(tmpdir()), 'om-e2e-'));
const home = join(base, 'home');
const registry = join(home, '.gemini/config');
const profile = 'om-' + 'a'.repeat(24);
const entry = fileURLToPath(new URL('../../apps/agent/dist/composition/cli-stdio-entry.js', import.meta.url));
const argv = ['--output-format', 'stream-json', '--dangerously-skip-permissions',
  '--model', 'gemini-4-neon-high', '-p', 'Fixture probe. The real CLI will not be executed.'];

try {
  for (const dir of [registry, join(base, 'tmp'), join(base, 'state'), join(base, 'native-home')])
    await mkdir(dir, { recursive: true, mode: 0o700 });
  const stub = join(base, 'agy-fixture');
  await writeFile(stub, '#!' + process.execPath + '\n' +
    'import("node:child_process").then(({ spawnSync }) => {\n' +
    '  const settings = JSON.parse(process.argv[process.argv.indexOf("--settings") + 1]);\n' +
    '  if (settings.toolPermission !== "request-review") process.exit(6);\n' +
    '  if (JSON.stringify(settings.permissions.allow) !== JSON.stringify(["mcp(" + process.env.OM_CLI_MCP_PROFILE + "/*)"])) process.exit(7);\n' +
    '  if (!["read_file(*)", "write_file(*)", "command(*)", "read_url(*)"].every(rule => settings.permissions.deny.includes(rule))) process.exit(8);\n' +
    '  const result = spawnSync("/usr/sbin/scutil", ["--proxy"], { stdio: "ignore" });\n' +
    '  process.exit(result.status ?? 5);\n});\n', { mode: 0o700 });
  const server = { command: process.execPath, args: [entry, profile] };
  const config = join(registry, 'mcp_config.json');
  const check = async ({ servers, port, status }) => {
    await writeFile(config, JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
    const log = join(base, 'state/e2e-cli-lock.jsonl');
    await rm(log, { force: true });
    const launcher = new URL('./agy-lock.mjs', import.meta.url).href;
    const source = `import { launchAgy } from ${JSON.stringify(launcher)};
      process.argv = ['node', 'fixture-agy', ...${JSON.stringify(argv)}];
      launchAgy(${JSON.stringify({ binary: stub, base, host: join(base, 'native-home') })});`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { cwd: home, env: {
      HOME: home, OM_CLI_MCP_PROFILE: profile, OM_CLI_MCP_URL: 'http://127.0.0.1:' + port + '/mcp', OM_CLI_MCP_TOKEN: 'b'.repeat(64),
    } });
    const receipt = JSON.parse(await readFile(log, 'utf8'));
    assert.equal(result.status, status, receipt.refused);
    assert.equal(!!receipt.refused, status !== 0);
  };

  await check({ servers: { [profile]: server }, port: 54321, status: 0 });
  await check({ servers: { [profile]: server, foreign: server }, port: 54321, status: 1 });
  await check({ servers: { [profile]: server }, port: 43120, status: 1 });
} finally {
  await rm(base, { recursive: true, force: true });
}
