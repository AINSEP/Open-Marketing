/** Written-only Cloud suite: structural HTTP host and real Jini SDK listener, no CLI inference. */
import { describe, expect, it } from 'vitest';
import { startMcpHttpToolServer } from '@jini-ai/mcp';
import { postGuardName } from '@open-marketing/contracts';
import type { AgentPluginUsageItem, ToolDescriptor } from '@open-marketing/contracts';
import { prepareCliBridge } from '../src/runtime/cli-bridge.js';
import { executeOmTool } from '../src/runtime/om-tools.js';
import type { ModelClient } from '../src/runtime/model.js';
import { cliRequest } from './support/cli.js';

const descriptor: ToolDescriptor = { name: 'execute_delegated_tool', description: 'Execute through OM policy', effects: ['write'], inputSchema: {
 type: 'object', properties: { toolId: { type: 'string' }, input: { type: 'object' } }, required: ['toolId', 'input'], additionalProperties: false,
} };
/** Structural transport calls Jini's declared handler; the real adapter exercises the SDK over loopback. */
async function bridgeFixture(required: { adapter: 'structural' | 'http'; tools?: readonly ToolDescriptor[]; pending?: boolean; cancelled?: boolean; plugin?: boolean; excluded?: boolean }) {
 const controller = new AbortController(); const answer = Promise.withResolvers<void>(); const waiting = Promise.withResolvers<void>();
 const calls: unknown[] = []; const events: { kind: string; payload: unknown }[] = []; const delivered: AgentPluginUsageItem[] = [];
 const request = { ...cliRequest(), excludedAgentPluginIds: required.excluded ? ['guidance'] : undefined };
 let id = 0;
 const card = { cardId: 'owner-card', operationId: 'operation-1', argumentsDigest: 'a'.repeat(64), arguments: { campaignId: 'campaign', amount: '17.00' },
  allowedChoices: ['allow', 'cancel'] as ('allow' | 'cancel')[], classification: 'spend' as const, expiresAt: 301000 };
 const client: ModelClient = { brokerBaseUrl: 'http://127.0.0.1:31000/api/agent/v1/model', system: '', tools: [descriptor],
  deadline: () => ({ signal: controller.signal, dispose() {} }), load: async () => { throw new Error('Unused'); }, publish: async () => ({ ok: true, value: undefined }),
  async executeTool({ call }) { calls.push(call); return { ok: true, value: required.pending ? { status: 'pending', operationId: call.operationId } : { status: 'completed', output: required.plugin
   ? { source: { id: 'guidance', name: 'Guidance', kind: 'agent-plugin' }, instructions: 'Private instruction' } : card.arguments } }; },
  readCard: async () => ({ ok: true, value: card }),
  async wait(input) { waiting.resolve(); await Promise.race([answer.promise, new Promise<void>(resolve => input.signal.addEventListener('abort', () => resolve(), { once: true }))]); },
  operation: async () => ({ ok: true, value: required.cancelled ? { status: 'cancelled', operationId: card.operationId } : { status: 'completed', operationId: card.operationId, output: { receipt: 'authoritative-OM' } } }),
 };
 let table: Parameters<typeof startMcpHttpToolServer>[0]['tools'] = [];
 let closed = 0; let session: string | undefined; let rpcId = 0;
 const structuralHost: typeof startMcpHttpToolServer = async input => {
  table = input.tools;
  return { url: 'http://127.0.0.1:39999/mcp', token: 'endpoint-capability', async close() { closed++; } };
 };
 const tools = required.tools ?? [descriptor];
 const endpoint = await prepareCliBridge({ tools, signal: controller.signal,
  startHttp: required.adapter === 'http' ? startMcpHttpToolServer : structuralHost,
  fetch: required.adapter === 'http' ? fetch : async () => new Response(null, { status: 405 }),
  executeTool: input => executeOmTool({ ...input, state: { request, signal: input.signal ?? controller.signal, tools },
   deps: { client, clock: { now: () => 1000 }, ids: { next: () => 'operation-' + ++id } },
   isActive: () => !controller.signal.aborted && !input.signal?.aborted, emit: event => events.push(event), pluginUsed: plugin => delivered.push(plugin) }),
 });
 async function rpc(input: { method: string; params: unknown }) {
  const response = await fetch(endpoint.url, { method: 'POST', headers: { authorization: 'Bearer ' + endpoint.token,
   'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}) },
   body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, ...input }), signal: controller.signal });
  session = response.headers.get('mcp-session-id') ?? session;
  const text = await response.text();
  const data = text.startsWith('event:') || text.startsWith('data:') ? text.split('\n').find(line => line.startsWith('data:'))?.slice(5).trim() : text;
  return { status: response.status, body: data ? JSON.parse(data) : null };
 }
 if (required.adapter === 'http') {
  const initialized = await rpc({ method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'offline-test', version: '1' } } });
  expect(initialized.status).toBe(200);
  const notified = await fetch(endpoint.url, { method: 'POST', headers: { authorization: 'Bearer ' + endpoint.token,
   'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}) },
   body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), signal: controller.signal });
  expect(notified.status).toBe(202);
 }
 async function invoke(input: Record<string, unknown>) {
  if (required.adapter === 'http') return (await rpc({ method: 'tools/call', params: { name: descriptor.name, arguments: input } })).body.result;
  return table[0].handler({ args: input, ctx: { baseUrl: 'http://127.0.0.1', fetchImpl: fetch, signal: controller.signal } });
 }
 return { endpoint, controller, answer, waiting: waiting.promise, calls, card, events, delivered, invoke, rpc,
  async close() { controller.abort(); answer.resolve(); await endpoint.close({}); }, closed: () => closed };
}
for (const adapter of ['structural', 'http'] as const) describe('run-scoped MCP bridge / ' + adapter, () => {
 it('uses authoritative exact arguments and mints a fresh operation identity instead of trusting CLI input', async () => {
  const f = await bridgeFixture({ adapter });
  try {
   const result = await f.invoke({ toolId: 'business-write', input: f.card.arguments });
   expect(f.calls).toEqual([{ name: 'execute_delegated_tool', operationId: 'operation-1', input: { toolId: 'business-write', input: f.card.arguments } }]);
   expect(result).toMatchObject({ content: [{ type: 'text', text: JSON.stringify(f.card.arguments) }] });
  } finally { await f.close(); }
 });
 it('holds the MCP call during the ONE OM spend card and returns only the server continuation', async () => {
  const f = await bridgeFixture({ adapter, pending: true });
  try {
   let resolved = false;
   const work = f.invoke({ toolId: 'business-spend', input: f.card.arguments }).then(result => { resolved = true; return result; });
   await f.waiting; expect(resolved).toBe(false);
   expect(f.events).toContainEqual({ kind: 'tool_requested', payload: { type: 'confirmation', card: f.card } });
   expect(f.card.allowedChoices).toEqual(['allow', 'cancel']);
   f.answer.resolve(); expect(await work).toMatchObject({ content: [{ text: '{"receipt":"authoritative-OM"}' }] });
   expect(f.events).toContainEqual({ kind: 'tool_result', payload: { type: 'confirmation_resolved', cardId: f.card.cardId, operationId: f.card.operationId, status: 'completed' } });
  } finally { await f.close(); }
 });
 it.each([false, true])('delivers and attributes guidance through the MCP bridge with excluded=%s', async excluded => {
  const f = await bridgeFixture({ adapter, plugin: true, excluded });
  try {
   const input = { toolId: 'addon_agent_plugin_' + 'a'.repeat(32), input: {} };
   const result = await f.invoke(input);
   if (excluded) {
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).not.toContain('Private instruction');
    expect(f.delivered).toEqual([]);
   } else {
    expect(JSON.stringify(result)).toContain('Private instruction');
    expect(f.delivered).toEqual([{ id: 'guidance', name: 'Guidance' }]);
   }
  } finally { await f.close(); }
 });
 it('stop during approval refuses a late authoritative output', async () => {
  const f = await bridgeFixture({ adapter, pending: true });
  try {
   const work = f.invoke({ toolId: 'business-spend', input: f.card.arguments }).catch(() => null);
   await f.waiting; f.controller.abort(); f.answer.resolve(); await work;
   expect(JSON.stringify(f.events)).not.toContain('authoritative-OM');
  } finally { await f.close(); }
 });
 it.each([
  { name: 'business-write', isError: true, message: 'You canceled this approval request. Do not retry unless the user asks.' },
  { name: postGuardName, isError: false, message: '{"status":"declined"}' },
 ])('reports a cancelled $name approval without a success receipt', async ({ name, isError, message }) => {
  const f = await bridgeFixture({ adapter, pending: true, cancelled: true });
  try {
   const work = f.invoke({ toolId: name, input: f.card.arguments })
    .catch(error => ({ isError: true, content: [{ type: 'text', text: error.message }] }));
   await f.waiting; f.answer.resolve(); const result = await work;
   expect(result.isError ?? false).toBe(isError);
   expect(result).toMatchObject({ content: [{ type: 'text', text: message }] });
   expect(JSON.stringify(result)).not.toContain('authoritative-OM');
   expect(f.events).toContainEqual({ kind: 'tool_result', payload: { type: 'confirmation_resolved', cardId: f.card.cardId, operationId: f.card.operationId, status: 'cancelled' } });
  } finally { await f.close(); }
 });
});

it('a failed authenticated listener preflight closes the prepared bridge and fails before launch', async () => {
 let closed = 0;
 await expect(prepareCliBridge({ tools: [descriptor], signal: new AbortController().signal,
  startHttp: async () => ({ url: 'http://127.0.0.1:39999/mcp', token: 'endpoint-only', async close() { closed++; } }),
  fetch: async () => new Response(null, { status: 403 }), executeTool: async () => { throw new Error('Must not execute'); },
 })).rejects.toMatchObject({ code: 'unavailable', category: 'bridge_failed',
  message: 'The CLI bridge listener returned HTTP 403 during preflight (expected 405).' });
 expect(closed).toBe(1);
});

it('publishes the server-supplied drawing descriptor on the native CLI MCP listener', async () => {
 const drawing: ToolDescriptor = {
  name: 'assistant_render_ui', description: 'Draw a surface', effects: ['write'],
  inputSchema: { type: 'object', properties: { components: { type: 'array' } }, required: ['components'] },
 };
 const f = await bridgeFixture({ adapter: 'http', tools: [descriptor, drawing] });
 try {
  const catalog = await f.rpc({ method: 'tools/list', params: {} });
  expect(catalog.body.result.tools).toContainEqual(expect.objectContaining({
   name: drawing.name, inputSchema: expect.objectContaining({ type: 'object', required: ['components'] }),
  }));
 } finally { await f.close(); }
});

it('aborts only the canceled request signal, preserving the other in-flight response', async () => {
 let table: Parameters<typeof startMcpHttpToolServer>[0]['tools'] = [];
 const run = new AbortController();
 const calls: { input: unknown; signal?: AbortSignal }[] = [];
 const gates: Array<(result: { content: string }) => void> = [];
 const bothStarted = Promise.withResolvers<void>();
 const endpoint = await prepareCliBridge({ tools: [descriptor], signal: run.signal,
  startHttp: async input => { table = input.tools; return { url: 'http://127.0.0.1:39999/mcp', token: 'endpoint-capability', async close() {} }; },
  fetch: async () => new Response(null, { status: 405 }),
  executeTool: async ({ call, signal }) => {
   calls.push({ input: call.input, signal });
   const gate = Promise.withResolvers<{ content: string }>();
   gates.push(gate.resolve);
   if (gates.length === 2) bothStarted.resolve();
   return gate.promise;
  },
 });
 try {
  const first = new AbortController(); const second = new AbortController();
  const invoke = ({ signal, toolId }: { signal: AbortSignal; toolId: string }) => table[0].handler({ args: { toolId, input: {} },
   ctx: { baseUrl: 'http://127.0.0.1', fetchImpl: fetch, signal } });
  const firstWork = invoke({ signal: first.signal, toolId: 'first' });
  const secondWork = invoke({ signal: second.signal, toolId: 'second' });
  await bothStarted.promise;
  // The tool sees a signal joined with the run's, not the raw request signal.
  expect(calls[0].signal).not.toBe(first.signal);
  first.abort();
  gates[0]({ content: 'first' }); gates[1]({ content: 'second' });
  await expect(firstWork).rejects.toThrow('OM run interrupted');
  await expect(secondWork).resolves.toEqual({ content: [{ type: 'text', text: 'second' }] });
  expect(calls.map(call => call.signal?.aborted)).toEqual([true, false]);
 } finally { await endpoint.close({}); }
});

it('aborts every in-flight request when the run itself is canceled', async () => {
 let table: Parameters<typeof startMcpHttpToolServer>[0]['tools'] = [];
 const run = new AbortController();
 const calls: { signal?: AbortSignal }[] = [];
 const gates: Array<(result: { content: string }) => void> = [];
 const bothStarted = Promise.withResolvers<void>();
 const endpoint = await prepareCliBridge({ tools: [descriptor], signal: run.signal,
  startHttp: async input => { table = input.tools; return { url: 'http://127.0.0.1:39999/mcp', token: 'endpoint-capability', async close() {} }; },
  fetch: async () => new Response(null, { status: 405 }),
  executeTool: async ({ signal }) => {
   calls.push({ signal });
   const gate = Promise.withResolvers<{ content: string }>();
   gates.push(gate.resolve);
   if (gates.length === 2) bothStarted.resolve();
   return gate.promise;
  },
 });
 try {
  const invoke = ({ signal, toolId }: { signal: AbortSignal; toolId: string }) => table[0].handler({ args: { toolId, input: {} },
   ctx: { baseUrl: 'http://127.0.0.1', fetchImpl: fetch, signal } });
  const firstWork = invoke({ signal: new AbortController().signal, toolId: 'first' });
  const secondWork = invoke({ signal: new AbortController().signal, toolId: 'second' });
  await bothStarted.promise;
  run.abort();
  gates[0]({ content: 'first' }); gates[1]({ content: 'second' });
  await expect(firstWork).rejects.toThrow('OM run interrupted');
  await expect(secondWork).rejects.toThrow('OM run interrupted');
  expect(calls.map(call => call.signal?.aborted)).toEqual([true, true]);
 } finally { await endpoint.close({}); }
});

it('serves a helper agent as a second client while the main one keeps its session', async () => {
 const f = await bridgeFixture({ adapter: 'http' });
 const headers = { authorization: 'Bearer ' + f.endpoint.token, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
 const send = ({ message, session }: { message: object; session?: string }) => fetch(f.endpoint.url, { method: 'POST',
  headers: { ...headers, ...(session ? { 'mcp-session-id': session } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', ...message }) });
 try {
  const started = await send({ message: { id: 1, method: 'initialize',
   params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'helper', version: '1' } } } });
  expect(started.status).toBe(200);
  const session = started.headers.get('mcp-session-id') ?? undefined;
  await started.text();
  expect(session).toBeTruthy();
  expect((await send({ session, message: { method: 'notifications/initialized' } })).status).toBe(202);
  const called = await send({ session, message: { id: 2, method: 'tools/call', params: { name: descriptor.name, arguments: { toolId: 'from-helper', input: {} } } } });
  expect(called.status).toBe(200);
  await called.text();
  await f.invoke({ toolId: 'from-main', input: {} });
  expect(f.calls).toEqual([
   { name: descriptor.name, operationId: 'operation-1', input: { toolId: 'from-helper', input: {} } },
   { name: descriptor.name, operationId: 'operation-2', input: { toolId: 'from-main', input: {} } },
  ]);
 } finally { await f.close(); }
});
