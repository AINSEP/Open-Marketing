/** Executable entry registered beside other personal MCP connectors. Imports do not start it. */
import { serveCliStdio } from '../runtime/cli-stdio.js';
import { bootFailureLine } from './boot-failure.js';

/** Keep exit and diagnostic handling at the executable boundary. */
export async function runStdioEntry({ host, serve }: {
 host: Pick<NodeJS.Process, 'argv' | 'env' | 'stdin' | 'stdout' | 'exitCode'> & { stderr: Pick<NodeJS.WriteStream, 'write'> };
 serve: typeof serveCliStdio;
}) {
 try {
  await serve({ profile: host.argv[2] ?? '', env: host.env, fetch, stdin: host.stdin, stdout: host.stdout });
 } catch (error) {
  host.stderr.write(bootFailureLine({ label: 'Open Marketing MCP bridge unavailable', error }));
  host.exitCode = 1;
 }
}

if (import.meta.main) await runStdioEntry({ host: process, serve: serveCliStdio });
