import { expect, it, vi } from 'vitest';
import { runCli } from '../src/main.ts';

vi.mock('../src/main.ts', () => ({ runCli: vi.fn().mockResolvedValue(2) }));

it('forwards arguments and stdio to the CLI and preserves its failure exit status', async () => {
  const previous = process.exitCode;
  const args = process.argv;
  try {
    process.argv = ['node', 'mcp-server.mjs', '--unknown'];
    await import('../bin/mcp-server.mjs');
    expect(runCli).toHaveBeenCalledWith({ args: ['--unknown'], stdin: process.stdin, stdout: process.stdout, stderr: process.stderr });
    expect(process.exitCode).toBe(2);
  } finally {
    process.exitCode = previous;
    process.argv = args;
  }
});

