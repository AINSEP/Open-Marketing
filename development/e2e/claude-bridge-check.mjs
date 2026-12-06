import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const temp = await realpath(tmpdir());
const base = await mkdtemp(join(temp, 'om-e2e-'));
const config = await mkdtemp(join(temp, 'jini-claude-mcp-'));
const plugin = JSON.parse(await readFile(new URL('../../content/agent-plugins/anthropic/plugin.json', import.meta.url), 'utf8'));
const declared = plugin.extensions['io.github.ainsep.openmarketing'].cliRuntimes.find(({ runtimeId }) => runtimeId === 'claude');

try {
  for (const dir of ['home', 'claude', 'state']) await mkdir(join(base, dir), { mode: 0o700 });
  const path = join(config, 'mcp.json');
  const entry = new URL('./claude-lock.mjs', import.meta.url).href;

  async function check({ port, status, tools = declared.allowedTools ?? [] }) {
    await writeFile(path, JSON.stringify({ mcpServers: { jini: {
      type: 'http', url: 'http://127.0.0.1:' + port + '/mcp', headers: { Authorization: 'Bearer ' + 'a'.repeat(64) },
    } } }), { mode: 0o600 });
    const witness = join(base, 'state/e2e-cli-lock.jsonl');
    await rm(witness, { force: true });
    const source = `import { launchClaude } from ${JSON.stringify(entry)};
      process.argv = ['node', 'mock-claude', ...JSON.parse(process.env.OM_TEST_ARGV)];
      launchClaude({ binary: '/usr/bin/true', base: ${JSON.stringify(base)}, host: ${JSON.stringify(join(base, 'home'))} });`;
    const argv = ['-p', '--strict-mcp-config', '--mcp-config', path, '--no-chrome', '--disable-slash-commands',
      '--disallowedTools', 'Bash', 'Write', 'Edit', 'Agent', 'WebFetch', 'WebSearch', '--allowedTools', ...tools,
      '--setting-sources', '', '--model', 'claude-sonnet-5-5', '--settings', JSON.stringify({ autoMemoryEnabled: false,
        permissions: { blockReadsOutsideWorkingDirectories: true }, sandbox: { enabled: true, failIfUnavailable: true } })];
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', source], { env: {
      HOME: join(base, 'home'), CLAUDE_CONFIG_DIR: join(base, 'claude'), TMPDIR: temp, OM_TEST_ARGV: JSON.stringify(argv),
    } });
    const receipt = JSON.parse(await readFile(witness, 'utf8'));
    assert.equal(child.status, status, receipt.refused);
    assert.equal(!!receipt.refused, status !== 0);
  }

  await check({ port: 54321, status: 0 });
  await check({ port: 43120, status: 1 });
  await check({ port: 54321, status: 1, tools: ['mcp__personal'] });
} finally {
  await Promise.all([rm(base, { recursive: true, force: true }), rm(config, { recursive: true, force: true })]);
}
