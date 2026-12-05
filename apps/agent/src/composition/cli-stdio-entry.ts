/** Executable entry registered beside other personal MCP connectors. Imports do not start it. */
import { serveCliStdio } from '../runtime/cli-stdio.js';

if (import.meta.main) {
 await serveCliStdio({ profile: process.argv[2] ?? '', env: process.env, fetch, stdin: process.stdin, stdout: process.stdout }).catch(() => {
  process.stderr.write('Open Marketing MCP bridge unavailable\n');
  process.exitCode = 1;
 });
}
