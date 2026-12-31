import { expect, it, vi } from 'vitest';
import type { Locale, RunEvent, StartRunRequest } from '@open-marketing/contracts';
import { toolRequestedPayloadSchema, toolResultPayloadSchema } from '@open-marketing/contracts';
import { createModelRuntime, type ExternalDriverTurn, type ModelClient } from '../src/runtime/model.js';

const scope = { ownerId: 'owner', workspaceId: 'workspace' };
const run: StartRunRequest = {
 protocolVersion: 1, runId: 'run', agentInstanceId: 'agent', conversationId: 'conversation', prompt: 'Read the file',
 runBearer: 'test-run-bearer'.padEnd(32, '-'),
 context: { scope, runId: 'run', correlationId: 'correlation', traceId: 'trace', principal: { kind: 'agent', runId: 'run', agentInstanceId: 'agent' } },
 grant: { protocolVersion: 1, grantId: 'grant', runId: 'run', agentInstanceId: 'agent', conversationId: 'conversation',
  scope, capabilities: ['model', 'events'], expiresAt: 10000, authenticationEpoch: 0, revoked: false },
};

const name = 'fixture_read';
function fixture({ drive, reporter, locale = 'en', output = 'ok' }: {
 reporter?: Parameters<typeof createModelRuntime>[0]['reporter']; drive(turn: ExternalDriverTurn): Promise<void>; locale?: Locale; output?: string;
}) {
 const published: RunEvent[] = [];
 const inputs: unknown[] = [];
 const client: ModelClient = {
  system: 'Use the fixture tool.',
  brokerBaseUrl: 'http://127.0.0.1:3000/api/agent/v1/model',
  tools: [{ name, description: 'Read fixture data.', inputSchema: { type: 'object' }, effects: ['read'] }],
  deadline: () => ({ signal: new AbortController().signal, dispose() {} }),
  async load() { return { ok: true, value: { locale, protocol: 'anthropic', messages: [],
   settings: { mode: 'model', provider: 'test-models', model: 'fixture', connectionId: 'connection' } } }; },
  async publish({ event }) { published.push(event); return { ok: true, value: undefined }; },
  async executeTool({ call }) { inputs.push(call.input); return { ok: true, value: { status: 'completed', output } }; },
 };
 let sequence = 0;
 const runtime = createModelRuntime({ reporter, client, externalDriver: drive, clock: { now: () => 1000 }, ids: { next: () => 'event-' + ++sequence } });
 return { runtime, published, inputs };
}

async function runToTerminal({ runtime, published }: ReturnType<typeof fixture>) {
 try {
  expect(await runtime.startRun(run)).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(['ended', 'error']).toContain(published.at(-1)?.kind));
  return published;
 } finally { await runtime.dispose({}); }
}

function replyText({ events }: { events: RunEvent[] }): string {
 return events.filter(event => event.kind === 'delta').map(event => (event.payload as { text: string }).text).join('');
}

function historyBytes({ events }: { events: RunEvent[] }): number {
 return events.reduce((total, event) => total + Buffer.byteLength(JSON.stringify(event)), 0);
}

it('keeps a long reply and ends it with the workspace-language cutoff notice', async () => {
 const events = await runToTerminal(fixture({
  locale: 'es',
  async drive({ onText }) {
   onText({ text: '😀'.repeat(32760) });
   onText({ text: 'original ending'.repeat(100) });
  },
 }));
 expect(events.at(-1)?.kind).toBe('ended');
 const text = replyText({ events });
 expect(text).toMatch(/^😀+\n\nEsta respuesta se cortó porque alcanzó el límite de 65\.536 caracteres\.$/u);
 expect(text.length).toBeLessThanOrEqual(65_536);
 expect(text.length).toBeGreaterThan(65_530);
});

it('keeps a reply at the exact message limit verbatim', async () => {
 const text = 'x'.repeat(65_536);
 const events = await runToTerminal(fixture({ async drive({ onText }) { onText({ text }); } }));
 expect(events.at(-1)?.kind).toBe('ended');
 expect(replyText({ events })).toBe(text);
});

it('leaves room for the answer after many large tool inputs', async () => {
 const input = { query: 'x'.repeat(60_000) };
 const f = fixture({ async drive({ executeTool, onText }) {
  for (let index = 0; index < 40; index++) await executeTool({ call: { id: 'call-' + index, name, input } });
  onText({ text: 'Finished reading.' });
 } });
 const events = await runToTerminal(f);
 expect(f.inputs).toHaveLength(40);
 expect(f.inputs.every(item => JSON.stringify(item) === JSON.stringify(input))).toBe(true);
 const requests = events.filter(event => event.kind === 'tool_requested');
 expect(requests).toHaveLength(40);
 expect(toolRequestedPayloadSchema.parse(requests[0]?.payload).call.input).toEqual(input);
 expect(toolRequestedPayloadSchema.parse(requests.at(-1)?.payload).call.input).not.toEqual(input);
 expect(historyBytes({ events })).toBeLessThanOrEqual(2_097_152);
 expect(replyText({ events })).toBe('Finished reading.');
 expect(events.at(-1)?.kind).toBe('ended');
});

it.each([
 { output: 'ok', count: 4100, detail: '8,192 saved steps', terminalSequence: 8192 },
 { output: 'x'.repeat(1900), count: 1500, detail: '2,097,152 bytes of saved history' },
])('keeps small tool results whole and reserves the terminal event at the $detail limit',
 async ({ output, count, detail, terminalSequence }) => {
  const events = await runToTerminal(fixture({ output, async drive({ executeTool, onText }) {
   onText({ text: 'Partial answer.' });
   for (let index = 0; index < count; index++) await executeTool({ call: { id: 'call-' + index, name, input: {} } });
  } }));
  expect(events.at(-1)).toMatchObject({ kind: 'error', payload: { detail: expect.stringContaining(detail) } });
  if (terminalSequence) expect(events.at(-1)?.sequence).toBe(terminalSequence);
  expect(replyText({ events })).toBe('Partial answer.');
  expect(historyBytes({ events })).toBeLessThanOrEqual(2_097_152);
  const results = events.filter(event => event.kind === 'tool_result');
  expect(results.length).toBeGreaterThan(100);
  expect(results.every(event => {
   const result = toolResultPayloadSchema.parse(event.payload).result;
   return result.status === 'completed' && result.output === output;
  })).toBe(true);
 }, 15_000);

it('reports the original model throw without changing the terminal reply', async () => {
 const error = Object.assign(Error('private'), { code: 'ECONNRESET' });
 const record = vi.fn(() => { throw Error('offline'); });
 const events = await runToTerminal(fixture({ reporter: { record }, async drive() { throw error; } }));
 expect(events.at(-1)).toMatchObject({ kind: 'error', payload: { code: 'unavailable' } });
 expect(JSON.stringify(events)).not.toContain('private');
 expect(record).toHaveBeenCalledWith(expect.objectContaining({ error, operation: 'agent.model', step: 'turn' }),
  expect.objectContaining({ attributes: expect.objectContaining({ 'om.run_id': 'run' }) }));
});
