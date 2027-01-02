import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { engineFixture } from './engine.js';

const calls = [{ name: 'bash', input: { command: 'echo made > shell.txt', description: 'Make a file' } }, { name: 'write', input: { filePath: 'edit.txt', content: 'made' } }];
/** Which files the assistant could make when asked to make one with its shell and one with its editor. */
export async function madeFiles({ permission, subagent }: { permission: object; subagent: boolean }): Promise<string[]> {
 const steps = [...calls.map(call => ({ call })), { text: 'Done.' }];
 const task = { call: { name: 'task', input: { description: 'Make', prompt: 'Make the files', subagent_type: 'general' } } };
 const f = await engineFixture({ protocol: 'anthropic', script: subagent ? [task, ...steps, { text: 'Main answer' }] : steps });
 try {
  await mkdir(join(f.home, '.config/opencode'), { recursive: true });
  await writeFile(join(f.home, '.config/opencode/opencode.json'), JSON.stringify({ permission }));
  expect(await f.ask()).toMatchObject({ text: subagent ? 'Main answer' : 'Done.', end: { kind: 'ended' } });
  return (await readdir(await f.workspace())).filter(name => name.endsWith('.txt')).sort();
 } finally { await f.close(); }
}
