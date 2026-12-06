import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

export function launchAgy({ binary, base, host }) {
  const argv = process.argv.slice(2);
  if (['--version', '--help', 'models'].includes(argv.join(' '))) {
    process.execve(binary, [binary, ...argv], { ...process.env, HOME: host });
    return;
  }
  const refusal = 'Antigravity print mode requires full access and cannot prove that only the fixture MCP server is loaded.';
  appendFileSync(join(base, 'state', 'e2e-cli-lock.jsonl'), JSON.stringify({ refused: refusal }) + '\n', { mode: 0o600 });
  assert.fail(refusal);
}
