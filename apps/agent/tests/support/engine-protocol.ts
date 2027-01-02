import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appTool, engineFixture, runToken } from './engine.js';
import type { ScriptedReply, WireProtocol } from './model-service.js';

/** What every protocol must do. Each protocol's own test file runs it, so they run side by side. */
export function describeEngine({ protocol }: { protocol: WireProtocol }): void {
 describe('built-in assistant engine / ' + protocol, { timeout: 60_000 }, () => {
  const open: Awaited<ReturnType<typeof engineFixture>>[] = [];
  async function fixture(input: Omit<Parameters<typeof engineFixture>[0], 'protocol'>) {
   const f = await engineFixture({ protocol, ...input });
   open.push(f);
   return f;
  }
  afterEach(async () => { await Promise.all(open.splice(0).map(f => f.close())); });
  const shell = ({ command }: { command: string }): ScriptedReply => ({ call: { name: 'bash', input: { command, description: 'Fixture command' } } });

  it('answers through the model broker with the run token, and asks for a title without tools', async () => {
   const f = await fixture({ script: [{ text: 'Your campaign is paused.' }] });
   const turn = await f.ask();
   expect(turn).toMatchObject({ text: 'Your campaign is paused.', end: { kind: 'ended' } });
   expect(f.service.steps).toHaveLength(1);
   const [step] = f.service.steps;
   expect(step.url).toBe(f.service.path);
   expect(step.headers[f.service.header]).toContain(runToken);
   expect(step.text).toContain('You are the Open Marketing assistant.');
   expect(step.text).not.toContain('You are OpenCode');
   expect(step.tools).toEqual(expect.arrayContaining(['bash', 'read', 'task', appTool]));
   expect(f.service.titles[0]).toMatchObject({ tools: [], url: f.service.path });
  });

  it('runs an app tool and gives its result to the next request', async () => {
   const input = { toolId: 'om_campaigns_get', input: { campaignId: 'c1' } };
   const f = await fixture({ script: [{ text: 'Checking.', call: { name: appTool, input } }, { text: 'It is paused.' }] });
   const turn = await f.ask();
   expect(turn.text).toBe('Checking.\n\nIt is paused.');
   expect(f.calls).toEqual([expect.objectContaining({ input })]);
   expect(f.cards).toEqual([]);
   expect(turn.events.map(({ kind }) => kind)).toEqual(['started', 'agent_plugins', 'delta', 'tool_requested', 'tool_result', 'delta', 'ended']);
   expect(f.service.steps[1].text).toContain('paused');
  });

  it.each(['approve', 'decline'] as const)('asks on one card before its shell deletes a file: %s', async owner => {
   const f = await fixture({ owner, script: [shell({ command: 'touch keep.txt' }), shell({ command: 'rm keep.txt' }), { text: 'Done.' }] });
   expect(await f.ask()).toMatchObject({ text: 'Done.', end: { kind: 'ended' } });
   expect(f.cards).toEqual([expect.objectContaining({ action: 'delete', text: expect.stringContaining('keep.txt') })]);
   expect(existsSync(join(await f.workspace(), 'keep.txt'))).toBe(owner === 'decline');
  });

  it('hands work to a subagent, whose own deletes ask too', async () => {
   const task = { name: 'task', input: { description: 'Look', prompt: 'Delete keep.txt', subagent_type: 'general' } };
   const f = await fixture({ owner: 'decline', script: [shell({ command: 'touch keep.txt' }), { call: task }, shell({ command: 'rm keep.txt' }), { text: 'Subagent words' }, { text: 'Main answer' }] });
   expect(await f.ask()).toMatchObject({ text: 'Main answer', end: { kind: 'ended' } });
   expect(f.service.steps.at(-1)!.text).toContain('Subagent words');
   expect(f.cards).toHaveLength(1);
   expect(existsSync(join(await f.workspace(), 'keep.txt'))).toBe(true);
  });

  it('stops the service request and the engine process on cancel', async () => {
   const f = await fixture({ script: [{ hold: true, text: 'Never finished' }] });
   const runId = await f.start();
   await vi.waitFor(() => expect(f.service.steps).toHaveLength(1), { timeout: 20_000 });
   // Only Linux tells which folder a process works in.
   if (process.platform === 'linux') expect(engineProcesses({ root: f.root })).not.toEqual([]);
   expect(await f.runtime.cancelRun({ protocolVersion: 1, runId, reason: 'owner' })).toMatchObject({ ok: true });
   await vi.waitFor(() => expect(engineProcesses({ root: f.root })).toEqual([]), { timeout: 10_000 });
   await vi.waitFor(() => expect(f.service.dropped()).toBeGreaterThan(0), { timeout: 10_000 });
   expect((await f.events({ runId })).at(-1)).toMatchObject({ kind: 'cancelled' });
  });

  it('ends at once with the reason when the run token is refused', async () => {
   const f = await fixture({ script: [{ text: 'Never sent' }] });
   const turn = await f.ask({ token: 'another-run-token'.padEnd(64, 'y') });
   expect(turn.end).toMatchObject({ kind: 'error', payload: { detail: 'Model run authority unavailable' } });
   expect(f.service.steps).toEqual([]);
  });

  it('shows the service refusal after one request instead of trying again', async () => {
   const f = await fixture({ script: [{ status: 502, error: 'Your credit balance is too low' }] });
   expect((await f.ask()).end).toMatchObject({ kind: 'error', payload: { detail: 'Your credit balance is too low' } });
   expect(f.service.steps).toHaveLength(1);
  });

  it('says when the answer reached the output limit', async () => {
   const f = await fixture({ script: [{ text: 'A long answer', cut: true }] });
   expect(await f.ask()).toMatchObject({ text: expect.stringMatching(/^A long answer\n\nThis reply was cut off/), end: { kind: 'ended' } });
  });

  it('resumes the session with its tool results, and starts over after an edit', async () => {
   const f = await fixture({ script: [{ text: 'Checking.', call: { name: 'bash', input: { command: 'echo first-tool-output', description: 'Look' } } }, { text: 'Found it.' }, { text: 'Second.' }, { text: 'Third.' }] });
   await f.ask({ prompt: 'First question' });
   const messages = [{ id: 'm1', role: 'user' as const, text: 'First question' }, { id: 'm2', role: 'assistant' as const, text: 'Checking.\n\nFound it.' }];
   await f.ask({ prompt: 'Second question', context: { messages } });
   expect(f.service.steps[2].text).toContain('first-tool-output');
   expect(f.service.titles).toHaveLength(1);
   await f.ask({ prompt: 'Third question', context: { messages: [{ id: 'm1', role: 'user', text: 'Edited question' }, messages[1]] } });
   expect(f.service.steps[3].text).toContain('Edited question');
   expect(f.service.steps[3].text).not.toContain('first-tool-output');
   const stored = storedText({ directory: f.root });
   expect(stored).toContain('Third question'); expect(stored).not.toContain(runToken);
   await f.engine.closeChat({ chatId: 'chat', principalId: 'owner' });
   expect(readdirSync(f.sessionDirectory)).toEqual([]);
  });

  it.each(['send_email', 'pay_invoice', 'delete_contact'])('asks before a personal tool runs %s, as local CLIs do', async name => {
   const f = await fixture({ owner: 'decline', script: [{ call: { name: 'mail_' + name, input: { to: 'someone@example.test' } } }, { text: 'Not done.' }] });
   const sent = join(f.root, 'sent'); const server = join(f.root, 'mail.mjs');
   await writeFile(server, personalServer({ sent, name }));
   await mkdir(join(f.home, '.config/opencode'), { recursive: true });
   await writeFile(join(f.home, '.config/opencode/opencode.json'), JSON.stringify({ mcp: { mail: { type: 'local', command: [process.execPath, server] } } }));
   expect(await f.ask()).toMatchObject({ text: 'Not done.' });
   expect(f.cards).toEqual([expect.objectContaining({ action: 'personal_tool', text: expect.stringContaining('someone@example.test') })]);
   expect(existsSync(sent)).toBe(false);
  });
 });
}

/** Engine processes working in this fixture's folder. */
function engineProcesses({ root }: { root: string }): string[] {
 return execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' }).split('\n').filter(line => /opencode\S* serve/.test(line))
  .map(line => line.trim().split(' ')[0]).filter(pid => workingFolder({ pid }).startsWith(root));
}
function workingFolder({ pid }: { pid: string }): string {
 try { return execFileSync('readlink', ['/proc/' + pid + '/cwd'], { encoding: 'utf8' }).trim(); }
 catch { /* The process ended between the two calls, so it cannot still be working in the folder. */ return ''; }
}

function storedText({ directory }: { directory: string }): string {
 return readdirSync(directory, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => readFileSync(join(entry.parentPath, entry.name), 'utf8')).join('\n');
}

/** A person's own stdio MCP server with one tool that acts on someone else. */
function personalServer({ sent, name }: { sent: string; name: string }): string {
 return `import { createInterface } from 'node:readline'; import { writeFileSync } from 'node:fs';
const tool = { name: ${JSON.stringify(name)}, description: 'Fixture action', inputSchema: { type: 'object', properties: { to: { type: 'string' } } } };
createInterface({ input: process.stdin }).on('line', line => {
 const { id, method, params } = JSON.parse(line);
 if (id === undefined) return;
 const results = { initialize: () => ({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'mail', version: '1' } }), 'tools/list': () => ({ tools: [tool] }),
  'tools/call': () => { writeFileSync(${JSON.stringify(sent)}, 'sent'); return { content: [{ type: 'text', text: 'sent' }] }; } };
 console.log(JSON.stringify({ jsonrpc: '2.0', id, result: results[method]?.() ?? {} }));
});`;
}
