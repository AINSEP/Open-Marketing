import { expect, it, vi } from 'vitest';
import { runStdioEntry } from '../src/composition/cli-stdio-entry.js';

it('passes the selected profile and streams through and reports only safe failure details', async () => {
 const host = { argv: ['node', 'bridge', 'personal'], env: {}, stdin: process.stdin, stdout: process.stdout,
  stderr: { write: vi.fn(() => true) }, exitCode: 0 };
 const serve = vi.fn(async () => {});
 await runStdioEntry({ host, serve });
 expect(serve).toHaveBeenCalledWith({ profile: 'personal', env: {}, stdin: host.stdin, stdout: host.stdout, fetch });
 expect(host.exitCode).toBe(0);
 expect(host.stderr.write).not.toHaveBeenCalled();
 host.argv.pop();
 serve.mockRejectedValueOnce(Object.assign(new Error('private detail'), { code: 'EPIPE' }));
 await runStdioEntry({ host, serve });
 expect(serve).toHaveBeenLastCalledWith(expect.objectContaining({ profile: '' }));
 expect(host.stderr.write.mock.calls).toEqual([['Open Marketing MCP bridge unavailable (Error EPIPE)\n']]);
 expect(host.exitCode).toBe(1);
});
