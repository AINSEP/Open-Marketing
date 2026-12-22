/** Executable entry registered beside other personal MCP connectors. Imports do not start it. */
import { serveCliStdio } from '../runtime/cli-stdio.js';
import { bootFailureLine } from './boot-failure.js';

if (import.meta.main) {
 await serveCliStdio({ profile: process.argv[2] ?? '', env: process.env, fetch, stdin: process.stdin, stdout: process.stdout }).catch((error: unknown) => {
  process.stderr.write(bootFailureLine({ label: 'Open Marketing MCP bridge unavailable', error }));
  process.exitCode = 1;
 });
}
