/** The built agent process and its embedded engine, through the real server and model broker, with a fixture service upstream.
 * Build the agent and server first. No test imports the agent implementation into the server. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import type { RunEvent } from '@open-marketing/contracts';
import { bootServer } from '../src/composition/index.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import type { ModelUpstream } from '../src/inbound/model.js';
import { removeStateRoot } from './state-root.js';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const savedKey = 'sk-fixture-saved-key-5f2c9d71';
const frame = (data: Record<string, unknown>) => (data.type ? 'event: ' + String(data.type) + '\n' : '') + 'data: ' + JSON.stringify(data) + '\n\n';
const shell = { name: 'bash', input: { command: 'env; echo shell-ran', description: 'Show the environment' } };

/** One shell command, then an answer. */
const services = {
 anthropic: { model: 'claude-sonnet-5-5', url: 'https://api.anthropic.com/v1/messages', reply({ answer }: { answer: boolean }) {
  const block = answer ? [{ type: 'text', text: '' }, { type: 'text_delta', text: 'All done.' }]
   : [{ type: 'tool_use', id: 'toolu_1', name: shell.name, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(shell.input) }];
  return [{ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'm', content: [], usage: { input_tokens: 10, output_tokens: 1 } } },
   { type: 'content_block_start', index: 0, content_block: block[0] }, { type: 'content_block_delta', index: 0, delta: block[1] }, { type: 'content_block_stop', index: 0 },
   { type: 'message_delta', delta: { stop_reason: answer ? 'end_turn' : 'tool_use' }, usage: { output_tokens: 5 } }, { type: 'message_stop' }].map(frame).join('');
 } },
 openai: { model: 'gpt-5.2', url: 'https://api.openai.com/v1/chat/completions', reply({ answer }: { answer: boolean }) {
  const delta = answer ? { content: 'All done.' } : { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: shell.name, arguments: JSON.stringify(shell.input) } }] };
  const base = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm' };
  return [{ ...base, choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason: answer ? 'stop' : 'tool_calls' }] },
   { ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } }].map(frame).join('') + 'data: [DONE]\n\n';
 } },
 google: { model: 'gemini-3-pro-preview', url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro-preview:streamGenerateContent?alt=sse', reply({ answer }: { answer: boolean }) {
  const part = answer ? { text: 'All done.' } : { functionCall: { name: shell.name, args: shell.input } };
  return frame({ candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } });
 } },
};

/** Arguments and environment of the agent and everything it started. Linux keeps them readable. */
function agentProcesses(): string[] {
 if (!existsSync('/proc/self/environ')) return [];
 return readdirSync('/proc').filter(name => /^\d+$/.test(name)).flatMap(pid => {
  try {
   const command = readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0');
   const ours = command.some(part => part.endsWith('/apps/agent/dist/composition/serve.js') || part.endsWith('/bin/opencode'));
   return ours ? [command.join(' ') + readFileSync('/proc/' + pid + '/environ', 'utf8')] : [];
  } catch { /* The process ended while it was read, so it cannot be searched; its earlier reads are kept. */ return []; }
 });
}

it.each(['anthropic', 'openai', 'google'] as const)('answers a %s chat with the saved key held only by the server', async provider => {
 const service = services[provider];
 const directory = await fs.mkdtemp(join(tmpdir(), 'om-engine-chain-')); const studioRoot = join(directory, 'studio'); const stateRoot = join(directory, 'state');
 await fs.mkdir(studioRoot); await fs.writeFile(join(studioRoot, 'index.html'), '<head><title>fixture</title></head>');
 const sent: Parameters<ModelUpstream['send']>[0][] = []; const processes: string[] = [];
 const upstream: ModelUpstream = { deadline: ({ timeoutMs }) => ({ signal: AbortSignal.timeout(timeoutMs), dispose() {} }), async send(input) {
  sent.push(input); processes.push(...agentProcesses());
  const { tools } = JSON.parse(input.body) as { tools?: unknown[] };
  return new Response(service.reply({ answer: !tools?.length || input.body.includes('shell-ran\\n') }), { headers: { 'content-type': 'text/event-stream' } });
 } };
 const observed: unknown[] = [];
 const boot = await bootServer({ env: { OM_STATE_ROOT: stateRoot }, clock: { now: () => Date.now() }, ids: { next: () => randomUUID() }, observer: { observe: event => { observed.push(event); } },
  io: { ...createNodeBootIo({ projectRoot, studioRoot, ready() {} }), modelLookup: async () => [{ id: service.model, label: 'Fixture', efforts: [] }], modelUpstream: upstream } });
 if (!boot.ok) throw new Error(boot.error.message);
 try {
  const origin = new URL(boot.value.studioUrl).origin;
  const owner = await readLocalOwner({ fs, stateRoot });
  if (!owner.ok) throw new Error(owner.error.message);
  const headers = { authorization: 'Bearer ' + owner.value.token, 'content-type': 'application/json' };
  const post = async ({ path, body }: { path: string; body: unknown }) => {
   const response = await fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(body) });
   expect(response.status).toBe(200);
   return (await response.json()).value;
  };
  // The key a person saves on the existing card is all the chat needs.
  await post({ path: '/api/addons/v1/integrations/token', body: { pluginId: provider, connectionId: 'saved', plaintext: savedKey } });
  await post({ path: '/api/assistant/settings', body: { mode: 'model', provider, model: service.model, connectionId: 'saved' } });
  const finished = ({ runId }: { runId: string }) => vi.waitFor(async () => {
   const { value } = await (await fetch(origin + '/api/runs/' + runId + '/events?after=0', { headers })).json() as { value: { status: string; events: RunEvent[] } };
   if (value.status === 'running') throw new Error('The run is still going');
   return value;
  }, { timeout: 40_000, interval: 50 });
  // A picked add-on, skill or folder adds a line that the chat neither saves nor shows.
  const run = await post({ path: '/api/runs', body: { prompt: 'Use these enabled add-ons when relevant: Fixture.\n\nLook around', typed: 'Look around' } });
  const page = await finished(run);
  expect(page.status, JSON.stringify(page.events.at(-1))).toBe('completed');
  const saved = (await (await fetch(origin + '/api/conversations/' + run.conversationId + '?limit=100', { headers })).json()).value;
  expect(saved.messages.at(-1).text).toBe('All done.');
  // Two steps and the session title, each counted.
  expect(saved.usageTotals).toMatchObject({ runs: 1, inputTokens: 30, outputTokens: 15 });
  expect(sent.map(({ url }) => url)).toEqual(Array(3).fill(service.url));
  for (const { headers: outgoing, body } of sent) { expect(JSON.stringify(outgoing)).toContain(savedKey); expect(body).not.toContain(savedKey); }
  if (process.platform === 'linux') expect(processes.length).toBeGreaterThan(1);
  expect(existsSync(join(stateRoot, 'engine-sessions'))).toBe(true);
  const places = new Map([...processes.map((text, index) => ['process ' + index + ' ' + text.slice(0, 80), text] as const), ['events', JSON.stringify(page)] as const, ['diagnostics', JSON.stringify(observed)] as const,
   ...readdirSync(stateRoot, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => [join(entry.parentPath, entry.name).slice(stateRoot.length), readFileSync(join(entry.parentPath, entry.name), 'latin1')] as const)]);
  expect([...places].filter(([, text]) => text.includes(savedKey)).map(([place]) => place)).toEqual([]);
  // The next turn continues the same session: what the shell printed is still there, and nothing is run again.
  const next = await finished(await post({ path: '/api/runs', body: { prompt: 'What did you see?', conversationId: run.conversationId } }));
  expect(next.status, JSON.stringify(next.events.at(-1))).toBe('completed');
  expect(sent).toHaveLength(4);
  expect(sent[3].body).toContain('shell-ran\\n');
  // Deleting the chat deletes what the engine kept of it.
  expect((await fetch(origin + '/api/conversations/' + run.conversationId, { method: 'DELETE', headers })).status).toBe(200);
  await vi.waitFor(() => expect(readdirSync(join(stateRoot, 'engine-sessions'))).toEqual([]));
 } finally { await boot.value.stop({}); await removeStateRoot({ path: directory }); }
}, 60_000);
