import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import enginePermissions from '../src/runtime/engine-permissions.js';
import { engineFixture } from './support/engine.js';

type Settings = Parameters<Awaited<ReturnType<typeof enginePermissions>>['config']>[0];
it.each<{ name: string; permission?: Settings['permission']; bash: object; edit: object; rest?: object }>([
 { name: 'nothing', bash: { '*': 'ask' }, edit: { '*': 'ask' } },
 { name: 'a denied tool', permission: { bash: 'deny' }, bash: { '*': 'deny' }, edit: { '*': 'ask' } },
 { name: 'everything denied', permission: 'deny', bash: { '*': 'deny' }, edit: { '*': 'deny' }, rest: { '*': 'deny' } },
 { name: 'everything allowed', permission: { '*': 'allow' }, bash: { '*': 'ask' }, edit: { '*': 'ask' }, rest: { '*': 'allow' } },
 { name: 'some commands denied', permission: { bash: { '*': 'allow', 'git push*': 'deny' } }, bash: { '*': 'ask', 'git push*': 'deny' }, edit: { '*': 'ask' } },
 { name: 'an exception to a denial', permission: { bash: { '*': 'deny', 'git status': 'allow' } }, bash: { '*': 'deny', 'git status': 'ask' }, edit: { '*': 'ask' } },
 { name: 'a pattern of names denied', permission: { 'ba*': 'deny', webfetch: 'deny' }, bash: { '*': 'deny' }, edit: { '*': 'ask' }, rest: { 'ba*': 'deny', webfetch: 'deny' } },
])('asks for shell commands and edits unless the person denied them: $name', async ({ permission, bash, edit, rest = {} }) => {
 const settings: Settings = { permission };
 await (await enginePermissions()).config(settings);
 // The last match counts in the engine, so the order matters too.
 expect(JSON.stringify(settings.permission)).toBe(JSON.stringify({ ...rest, bash, edit }));
});

const calls = [{ name: 'bash', input: { command: 'echo made > shell.txt', description: 'Make a file' } }, { name: 'write', input: { filePath: 'edit.txt', content: 'made' } }];
/** Which files the assistant could make when asked to make one with its shell and one with its editor. */
async function madeFiles({ permission, subagent }: { permission: object; subagent: boolean }): Promise<string[]> {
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

it.each([
 { name: 'the main agent, nothing denied', subagent: false, permission: {}, made: ['edit.txt', 'shell.txt'] },
 { name: 'a subagent, nothing denied', subagent: true, permission: {}, made: ['edit.txt', 'shell.txt'] },
 { name: 'a subagent, both denied', subagent: true, permission: { bash: 'deny', edit: 'deny' }, made: [] },
])("does what the person's own settings allow: $name", async ({ permission, subagent, made }) => {
 expect(await madeFiles({ permission, subagent })).toEqual(made);
}, 60_000);
