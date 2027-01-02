import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import * as files from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { deleteEngineChat, openEngineChat } from '../src/runtime/engine-sessions.js';
import { startModelGate } from '../src/runtime/engine-gate.js';
import { appTool, engineFixture } from './support/engine.js';

const picture = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const open: { close(): Promise<void> }[] = [];
async function fixture(input: Omit<Parameters<typeof engineFixture>[0], 'protocol'>) {
 const f = await engineFixture({ protocol: 'anthropic', ...input });
 open.push(f);
 return f;
}
afterEach(async () => { await Promise.all(open.splice(0).map(f => f.close())); });

it('sends the same guidance, time, screen, earlier messages, documents and pictures as the direct path', async () => {
 const f = await fixture({ script: [{ text: 'Answer' }] });
 await f.ask({ prompt: 'What is this?', replyLength: 'short', screen: { page: 'playground', tab: 'canvas' } as never,
  documents: [{ name: 'plan.txt', bytes: new TextEncoder().encode('Budget is 40 dollars') }],
  context: { locale: 'de', earlierOmitted: true, messages: [{ id: 'm1', role: 'user', text: 'Earlier question' }, { id: 'm2', role: 'assistant', text: 'Earlier answer' }],
   workspaceTime: { nowIso: '2027-01-01T10:00:00.000Z', nowEpochMs: 1798797600000, timeZone: 'Europe/Berlin', localDate: '2027-01-01', localWeekday: 'Friday' },
   images: [{ mimeType: 'image/png', data: picture }] } });
 const { body } = f.service.steps[0] as unknown as { body: { system: { text: string }[]; messages: { content: { type: string; text?: string; source?: { data: string } }[] }[] } };
 const system = body.system.map(({ text }) => text).join('\n');
 expect(system).toContain('Reply in Deutsch');
 // What changes from turn to turn stays out of the instructions, which the service ties saved thinking to.
 expect(system).not.toContain('Workspace time');
 const [{ content }] = body.messages;
 const text = content.map(part => part.text ?? '').join('\n');
 for (const part of ['What is this?', 'Workspace time at the start of this turn: Friday', 'Charts and tables you draw appear on the Playground canvas', 'Budget is 40 dollars',
  'Earlier question', 'Earlier answer', 'earlier messages in this chat were left out']) expect(text).toContain(part);
 expect(content.find(({ type }) => type === 'image')?.source?.data).toBe(picture);
}, 60_000);

it('shows the model a picture and a refusal reason from an app tool', async () => {
 const call = { name: appTool, input: { toolId: 'page.screenshot', input: {} } };
 let turn = 0;
 const f = await fixture({ script: [{ call }, { call }, { text: 'Seen.' }], tool: () => ++turn === 1
  ? { ok: true, value: { status: 'completed', output: { image: { mimeType: 'image/png', data: picture }, text: 'The page' } } }
  : { ok: false, error: { code: 'invalid_input', message: 'The button is hidden', retryable: false } } });
 const result = await f.ask();
 expect(result.text).toBe('Seen.');
 expect(f.service.steps[1].text).toContain(picture);
 expect(f.service.steps[2].text).toContain('invalid_input');
 expect(JSON.stringify(result.events)).not.toContain(picture);
}, 60_000);

it('ends the turn when a tool outcome is unknown, so nothing is tried twice', async () => {
 const call = { name: appTool, input: { toolId: 'om_campaign_deploy_paused', input: {} } };
 const f = await fixture({ script: [{ call }, { call }, { text: 'Tried again.' }], tool: () => ({ ok: false, unknownOutcome: true, error: { code: 'unavailable', message: 'The reply was lost', retryable: false } }) });
 const turn = await f.ask();
 expect(turn.end).toMatchObject({ kind: 'error', payload: { code: 'unavailable' } });
 expect(turn.end.payload).not.toHaveProperty('detail');
 expect(f.calls).toHaveLength(1);
 expect(f.service.steps).toHaveLength(1);
}, 60_000);

it('adds no internal words when two tools of one step fail', async () => {
 const call = ({ campaignId }: { campaignId: string }) => ({ name: appTool, input: { toolId: 'om_campaign_deploy_paused', input: { campaignId } } });
 const f: Awaited<ReturnType<typeof engineFixture>> = await fixture({ script: [{ call: call({ campaignId: 'c1' }), also: call({ campaignId: 'c2' }) }, { text: 'Tried again.' }],
  async tool() {
   // Both are running before either fails.
   await vi.waitFor(() => expect(f.calls).toHaveLength(2));
   return { ok: false, unknownOutcome: true, error: { code: 'unavailable', message: 'The reply was lost', retryable: false } };
  } });
 const { end } = await f.ask();
 expect(end).toMatchObject({ kind: 'error', payload: { code: 'unavailable' } });
 expect(end.payload).not.toHaveProperty('detail');
}, 60_000);

it('keeps text already shown and does not repeat it when the service breaks off', async () => {
 const f = await fixture({ script: [{ breakOff: true, text: 'Partial' }] });
 expect(await f.ask()).toMatchObject({ text: 'Partial', end: { kind: 'error' } });
 expect(f.service.steps).toHaveLength(1);
}, 60_000);

it('names what is missing when the engine cannot load or start', async () => {
 const absent = await fixture({ script: [{ text: 'x' }], loadHarness: async () => { throw new Error("Cannot find package '@opencode-ai/sdk'"); } });
 expect((await absent.ask()).end).toMatchObject({ kind: 'error', payload: { detail: "The built-in assistant could not start: Cannot find package '@opencode-ai/sdk'" } });
 const unsupported = await fixture({ script: [{ text: 'x' }], loadHarness: async () => {
  const { createAgentHarness } = await import('@jini-ai/agent-harness/opencode');
  return { createAgentHarness: options => createAgentHarness({ ...options, openCodeBinaryPath: '/absent/opencode' }) };
 } });
 expect((await unsupported.ask()).end).toMatchObject({ kind: 'error', payload: { detail: expect.stringMatching(/^The built-in assistant could not start: .*opencode/) } });
 expect(unsupported.service.steps).toEqual([]);
}, 60_000);

it('gives shell commands the person’s environment and folder, not the app’s', async () => {
 vi.stubEnv('OM_AGENT_CONTROL_TOKEN', 'app-only-control-token');
 try {
  const f = await fixture({ script: [{ call: { name: 'bash', input: { command: 'pwd; env', description: 'Look' } } }, { text: 'Done.' }] });
  await f.ask();
  const { text } = f.service.steps[1];
  expect(text).toContain(await f.workspace());
  expect(text).not.toContain('app-only-control-token');
 } finally { vi.unstubAllEnvs(); }
}, 60_000);

it('does not load the engine when the agent starts', () => {
 const entry = fileURLToPath(new URL('../src/composition/serve.ts', import.meta.url));
 const script = `import { registerHooks } from 'node:module'; const seen = [];
registerHooks({ resolve(name, context, next) { const found = next(name, context); if (/agent-harness\\/dist\\/(?:opencode|adapters|pi)|.*\\/node_modules\\/@?opencode-ai\\//.test(found.url)) seen.push(found.url); return found; } });
await import(${JSON.stringify(entry)}); console.log('loaded ' + JSON.stringify(seen));`;
 expect(execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)) })).toContain('loaded []');
}, 30_000);

it('keeps the newest 200 chats and never brings back one deleted during its turn', async () => {
 const directory = await files.mkdtemp(join(tmpdir(), 'om-engine-chats-'));
 open.push({ close: () => files.rm(directory, { recursive: true, force: true }) });
 const context = { messages: [] };
 const turn = { text: 'q', prompt: 'q', reply: 'a', exactSecrets: [] };
 for (let index = 0; index < 202; index++) {
  const owned = { fs: files, directory, chatId: 'chat-' + index };
  await (await openEngineChat({ ...owned, context, note: '' })).save(turn);
 }
 expect(await files.readdir(directory)).toHaveLength(200);
 const owned = { fs: files, directory, chatId: 'deleted' };
 const chat = await openEngineChat({ ...owned, context, note: '' });
 await deleteEngineChat(owned);
 await chat.save(turn);
 expect(await files.readdir(directory)).toHaveLength(200);
}, 30_000);

it('stores and continues a chat although listed files disappear before they are read', async () => {
 const directory = await files.mkdtemp(join(tmpdir(), 'om-engine-chats-'));
 open.push({ close: () => files.rm(directory, { recursive: true, force: true }) });
 const turn = { text: 'q', prompt: 'q + time', reply: 'a', exactSecrets: [] };
 for (let index = 0; index < 200; index++) await (await openEngineChat({ fs: files, directory, chatId: 'chat-' + index, context: { messages: [] }, note: '' })).save(turn);
 const vanish = new Set<string>();
 // Another chat is deleted, and a draft is renamed, between the listing and the reading.
 const gone = async ({ path }: { path: string }) => { if ([...vanish].some(name => path.endsWith(name))) await files.rm(path, { force: true }); };
 const fs = { ...files, stat: (async (path: string) => { await gone({ path }); return files.stat(path); }) as typeof files.stat,
  readFile: (async (path: string, encoding: 'utf8') => { await gone({ path }); return files.readFile(path, encoding); }) as typeof files.readFile };
 const owned = { fs, directory, chatId: 'chat', note: '' };
 const chat = await openEngineChat({ ...owned, context: { messages: [] } });
 const mine = (await files.readdir(directory)).filter(name => !name.endsWith('.tmp'));
 vanish.add(mine.find(name => name !== createHash('sha256').update('chat').digest('hex') + '.chat.json')!);
 await chat.save(turn);
 expect(await files.readdir(directory)).toHaveLength(200);
 vanish.add('.tmp');
 const draft = join(directory, createHash('sha256').update('chat').digest('hex') + '.opencode.json.1.tmp');
 const context = { messages: [{ id: '1', role: 'user' as const, text: 'q' }, { id: '2', role: 'assistant' as const, text: 'a' }] };
 await files.writeFile(draft, 'draft');
 expect((await openEngineChat({ ...owned, context })).history.map(({ content }) => content)).toEqual(['q + time', 'a']);
 // Any other failure is still reported.
 const refused = { ...files, stat: (async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); }) as typeof files.stat };
 await (await openEngineChat({ ...owned, fs: files, context: { messages: [] } })).save(turn);
 await expect(openEngineChat({ ...owned, fs: refused, context })).rejects.toThrow('denied');
}, 30_000);

it('continues a long chat of which only the newest part is sent', async () => {
 const directory = await files.mkdtemp(join(tmpdir(), 'om-engine-chats-'));
 open.push({ close: () => files.rm(directory, { recursive: true, force: true }) });
 const owned = { fs: files, directory, chatId: 'chat', note: '' };
 const saved = [{ id: '1', role: 'user' as const, text: 'one' }, { id: '2', role: 'assistant' as const, text: 'two' }];
 await (await openEngineChat({ ...owned, context: { messages: saved } })).save({ text: 'three', prompt: 'three + time', reply: 'four', exactSecrets: [] });
 const newest = [{ id: '3', role: 'user' as const, text: 'three' }, { id: '4', role: 'assistant' as const, text: 'four' }];
 const resumed = await openEngineChat({ ...owned, context: { messages: newest, earlierOmitted: true } });
 expect(resumed.history.map(({ content }) => content)).toEqual(['one', 'two', 'three + time', 'four']);
 await resumed.save({ text: 'five', prompt: 'five', reply: 'six', exactSecrets: [] });
 // The same two messages without the mark are a chat that was cut back, for example to regenerate an answer.
 const restarted = await openEngineChat({ ...owned, context: { messages: newest } });
 expect(restarted.history.map(({ content }) => content)).toEqual(['three', 'four']);
});

it('starts a chat again from its saved messages once the stored session is large', async () => {
 const directory = await files.mkdtemp(join(tmpdir(), 'om-engine-chats-'));
 open.push({ close: () => files.rm(directory, { recursive: true, force: true }) });
 const owned = { fs: files, directory, chatId: 'chat', note: '' };
 await (await openEngineChat({ ...owned, context: { messages: [] } })).save({ text: 'one', prompt: 'one + time', reply: 'two', exactSecrets: [] });
 const [record] = await files.readdir(directory);
 const session = join(directory, record.replace('.chat.json', '.opencode.json'));
 const context = { messages: [{ id: '1', role: 'user' as const, text: 'one' }, { id: '2', role: 'assistant' as const, text: 'two' }] };
 const contents = ({ history }: Awaited<ReturnType<typeof openEngineChat>>) => history.map(({ content }) => content);
 const saved = await files.readFile(join(directory, record));
 await files.writeFile(session, 'x'.repeat(1000));
 expect(contents(await openEngineChat({ ...owned, context }))).toEqual(['one + time', 'two']);
 await files.writeFile(join(directory, record), saved);
 expect(contents(await openEngineChat({ ...owned, context, turnBytes: 1024 * 1024 }))).toEqual(['one', 'two']);
 expect(await files.readdir(directory)).toEqual([record]);
});

it('asks the engine again when its first message was lost on a stale connection, and keeps the chat session', async () => {
 const attempts: string[][] = []; let sessions: string[] = [];
 const f = await fixture({ script: [{ text: 'unused' }], loadHarness: async () => ({ createAgentHarness: ({ sessionDirectory }) => ({
  async run({ prompt, history, onEvent }) {
   const [record] = (await files.readdir(sessionDirectory!)).filter(name => name.endsWith('.chat.json'));
   const session = join(sessionDirectory!, record.replace('.chat.json', '.opencode.json'));
   sessions = [...sessions, await files.readFile(session, 'utf8').catch(() => /* Expected on the first attempt, because a new chat has no session file yet. */ 'none')];
   attempts.push([prompt, ...history!.map(({ content }) => content)]);
   await files.writeFile(session, 'session ' + attempts.length);
   if (attempts.length !== 2) { onEvent?.({ event: 'agent', payload: { type: 'text_delta', delta: 'Here.' } }); return { reason: 'done' }; }
   onEvent?.({ event: 'agent', payload: { type: 'error', message: 'fetch failed' } });
   return { reason: 'error' };
  } }) }) });
 await f.ask({ prompt: 'One' });
 const messages = [{ id: '1', role: 'user' as const, text: 'One' }, { id: '2', role: 'assistant' as const, text: 'Here.' }];
 expect(await f.ask({ prompt: 'Two', context: { messages } })).toMatchObject({ text: 'Here.', end: { kind: 'ended' } });
 expect(attempts).toEqual([['One'], ['Two', 'One', 'Here.'], ['Two', 'One', 'Here.']]);
 expect(sessions).toEqual(['none', 'session 1', 'session 1']);
});

const unfinished = ({ text }: { text: string }) => ({ messages: [{ id: 'm1', role: 'user' as const, text }, { id: 'm2', role: 'assistant' as const, text: '' }] });
const look = { call: { name: 'bash', input: { command: 'echo first-tool-output', description: 'Look' } } };
it.each([
 { name: 'the service failed', reply: { status: 502, error: 'Overloaded' }, end: 'error' },
 { name: 'the service broke off', reply: { breakOff: true, text: 'Partial' }, end: 'error' },
 { name: 'the reply reached its length limit', reply: { text: 'word '.repeat(14_000) }, end: 'ended' },
])('keeps the steps already done when $name', async ({ reply, end }) => {
 const f = await fixture({ script: [look, reply, { text: 'Carried on.' }] });
 expect((await f.ask({ prompt: 'First' })).end.kind).toBe(end);
 expect(await f.ask({ prompt: 'Continue', context: unfinished({ text: 'First' }) })).toMatchObject({ text: 'Carried on.', end: { kind: 'ended' } });
 expect(f.service.steps[2].text).toContain('first-tool-output');
}, 60_000);

it('keeps the steps already done when the person stops the reply and writes again at once', async () => {
 const f = await fixture({ script: [look, { hold: true, text: 'Never finished' }, { text: 'Carried on.' }] });
 const runId = await f.start({ prompt: 'First' });
 await vi.waitFor(() => expect(f.service.steps).toHaveLength(2), { timeout: 20_000 });
 await f.runtime.cancelRun({ protocolVersion: 1, runId, reason: 'owner' });
 expect(await f.ask({ prompt: 'Continue', context: unfinished({ text: 'First' }) })).toMatchObject({ text: 'Carried on.', end: { kind: 'ended' } });
 expect(f.service.steps[2].text).toContain('first-tool-output');
}, 60_000);

it('starts a chat again when the service twice refuses what its session holds', async () => {
 const refusal = { status: 502, error: 'prompt is too long' };
 const f = await fixture({ script: [look, refusal, refusal, { text: 'Started again.' }] });
 await f.ask({ prompt: 'First' });
 const first = unfinished({ text: 'First' });
 expect((await f.ask({ prompt: 'Second', context: first })).end.kind).toBe('error');
 expect(f.service.steps[2].text).toContain('first-tool-output');
 await f.ask({ prompt: 'Third', context: { messages: [...first.messages, ...unfinished({ text: 'Second' }).messages] } });
 expect(f.service.steps[3].text).not.toContain('first-tool-output');
 for (const text of ['First', 'Second', 'Third']) expect(f.service.steps[3].text).toContain(text);
}, 60_000);

const endings = [{ name: 'step limit', asked: true, outcome: { reason: 'error' as const, limit: 'maxSteps' as const }, third: { prompt: 'Three', history: ['One', '', 'Two', 'So far.'] } },
 // The engine never asked the model about "Two", so the session goes back to what it was and "Two" goes along with the next message.
 { name: 'early stop', asked: false, outcome: { reason: 'cancelled' as const }, third: { prompt: 'Two\n\nThree', history: ['One', ''] } },
 { name: 'failed start', asked: false, outcome: { reason: 'error' as const }, third: { prompt: 'Two\n\nThree', history: ['One', ''] } }];
it.each(endings)('continues the session after a turn that ended with a $name', async ({ asked, outcome, third }) => {
 const turns: { prompt: string; history: string[]; session: string }[] = [];
 const f = await fixture({ script: [{ text: 'unused' }], loadHarness: async () => ({ createAgentHarness: ({ baseUrl, sessionDirectory }) => ({
  async run({ prompt, history, onEvent }) {
   const [record] = (await files.readdir(sessionDirectory!)).filter(name => name.endsWith('.chat.json'));
   const session = join(sessionDirectory!, record.replace('.chat.json', '.opencode.json'));
   turns.push({ prompt, history: history!.map(({ content }) => content), session: await files.readFile(session, 'utf8').catch(() => /* Expected on the first turn, because a new chat has no session file yet. */ 'none') });
   await files.writeFile(session, 'session ' + turns.length);
   if (turns.length !== 2) return { reason: 'done' };
   if (asked) { await fetch(baseUrl!); onEvent?.({ event: 'agent', payload: { type: 'text_delta', delta: 'So far.' } }); }
   return outcome;
  } }) }) });
 const one = unfinished({ text: 'One' }).messages;
 await f.ask({ prompt: 'One' });
 await f.ask({ prompt: 'Two', context: { messages: one } });
 await f.ask({ prompt: 'Three', context: { messages: [...one, ...unfinished({ text: 'Two' }).messages] } });
 expect(turns).toEqual([{ prompt: 'One', history: [], session: 'none' }, { prompt: 'Two', history: ['One', ''], session: 'session 1' },
  { ...third, session: asked ? 'session 2' : 'session 1' }]);
});

it('says when a turn used all its tool steps', async () => {
 const f = await fixture({ script: [{ text: 'unused' }], loadHarness: async () => ({ createAgentHarness: () => ({
  async run({ limits, onEvent }) { expect(limits).toEqual({ maxSteps: 100 }); onEvent?.({ event: 'agent', payload: { type: 'text_delta', delta: 'So far.' } }); return { reason: 'error', limit: 'maxSteps' }; } }) }) });
 expect(await f.ask()).toMatchObject({ text: 'So far.\n\nThe assistant reached its tool-step limit. Ask it to continue.', end: { kind: 'ended' } });
});

it('the model gate serves only its own address and never fails the turn for a title', async () => {
 const service = createServer((_request, response) => { response.writeHead(502, { 'content-type': 'application/json' }).end('{"error":{"message":"down"}}'); });
 service.listen(0, '127.0.0.1');
 await once(service, 'listening');
 const failed = vi.fn();
 const gate = await startModelGate({ target: 'http://127.0.0.1:' + (service.address() as AddressInfo).port, fetch, signal: new AbortController().signal, failed });
 open.push({ async close() { await gate.close(); service.close(); } });
 const post = ({ url, body }: { url: string; body: unknown }) => fetch(url, { method: 'POST', body: JSON.stringify(body) });
 expect((await post({ url: new URL('/v1/messages', gate.baseUrl).href, body: {} })).status).toBe(404);
 await expect(post({ url: gate.baseUrl + '/v1/messages', body: { messages: [] } })).rejects.toThrow();
 expect(failed).not.toHaveBeenCalled();
 await expect(post({ url: gate.baseUrl + '/v1/messages', body: { tools: [{}] } })).rejects.toThrow();
 expect(failed).toHaveBeenCalledWith({ error: new Error('down') });
});
