import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

const execute = promisify(execFile);
const require = createRequire(new URL('../../apps/agent/package.json', import.meta.url));
const stepId = z.uuid();
const toolResult = z.object({ role: z.literal('tool'), name: z.string().min(1), content: z.json() });
const turn = z.object({
  runId: z.string().min(1), step: stepId,
  messages: z.array(z.object({ role: z.enum(['system', 'user', 'assistant', 'tool']), content: z.json() }).passthrough()),
  tools: z.array(z.object({ id: z.string(), description: z.string(), inputSchema: z.json() })),
  results: z.array(toolResult),
});
const read = z.union([z.strictObject({ pending: z.literal(true) }), turn]);
const acknowledgement = z.strictObject({ accepted: z.literal(true), step: stepId });

export async function driverPrerequisite({ directory }) {
  try {
    require.resolve('@jini-ai/agent-runtime/providers/external-driver');
    const entry = require.resolve('@jini-ai/agent-runtime');
    const cli = join(dirname(entry), 'bin/jini-driver.js');
    await access(cli, constants.R_OK);
    assert(directory && isAbsolute(directory));
    const info = await lstat(directory);
    assert(info.isDirectory() && info.uid === process.getuid() && (info.mode & 0o077) === 0);
    return cli;
  } catch {
    throw new Error('JINI_EXTERNAL_DRIVER=1 requires the published Jini driver and a private absolute JINI_DRIVER_DIR');
  }
}

/** Only pass the directory and run selector. Jini owns ticket discovery and authentication. */
export function driverForRun({ runId, directory, signal }, { command, args = [], env = {} }) {
  async function invoke({ argv, schema }) {
    signal.throwIfAborted();
    let stdout;
    try {
      ({ stdout } = await execute(command, [...args, ...argv], {
        env: { ...env, JINI_DRIVER_DIR: directory, JINI_DRIVER_RUN_ID: runId },
        signal, timeout: 32_000, maxBuffer: 8 * 1024 * 1024,
      }));
    } catch {
      signal.throwIfAborted();
      throw new Error('jini-driver command failed');
    }
    try { return schema.parse(JSON.parse(stdout)); }
    catch { throw new Error('Invalid jini-driver response'); }
  }
  async function poll({ argv, previous }) {
    while (true) {
      const response = await invoke({ argv, schema: read });
      if ('pending' in response) continue;
      assert(response.runId === runId && response.step !== previous, 'jini-driver response did not match the requested run or step');
      return response;
    }
  }
  async function submit({ argv, step }) {
    const response = await invoke({ argv, schema: acknowledgement });
    assert(response.step === step, 'jini-driver acknowledgement did not match the submitted step');
    return response;
  }
  return {
    next: () => poll({ argv: ['next'] }),
    result: ({ step }) => poll({ argv: ['result', stepId.parse(step)], previous: step }),
    tool: ({ step, name, input, text }) => submit({
      step, argv: ['tool', stepId.parse(step), name, JSON.stringify(input), ...(text === undefined ? [] : [text])],
    }),
    reply: ({ step, text }) => submit({ step, argv: ['reply', stepId.parse(step), text] }),
  };
}

async function main() {
  const [verb, runId, step, value, input, text] = process.argv.slice(2);
  const directory = process.env.JINI_DRIVER_DIR;
  const cli = await driverPrerequisite({ directory });
  const driver = driverForRun({ runId: z.string().min(1).parse(runId), directory, signal: AbortSignal.timeout(300_000) },
    { command: process.execPath, args: [cli] });
  const commands = {
    next: () => driver.next(),
    result: () => driver.result({ step }),
    tool: () => driver.tool({ step, name: value, input: z.record(z.string(), z.json()).parse(JSON.parse(input)), text }),
    reply: () => driver.reply({ step, text: value }),
  };
  const result = await commands[z.enum(['next', 'result', 'tool', 'reply']).parse(verb)]();
  process.stdout.write(JSON.stringify(result) + '\n');
}

if (import.meta.main) main().catch(() => { /* The command reports failure without printing private driver input. */
  process.stderr.write('External driver command failed\n');
  process.exitCode = 1;
});
