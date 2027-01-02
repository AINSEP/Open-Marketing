import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { RunEvent, StartRunRequest } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import type { createAgentControlClient } from '../src/agent-client/index.js';
import { createLocalAgent } from '../src/composition/agent.js';
import { createAssistantTrace } from '../src/composition/assistant-trace.js';
import type { AssistantRuns } from '../src/runs.js';

const scope = { ownerId: 'owner', workspaceId: 'workspace' };
const context = { scope, principal: { kind: 'owner' as const, ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
const success = { ok: true, value: undefined } as const;
const incidentId = 'ERR-ABCD-ABCD-ABCD-ABCD';

async function fixture({ traceEnabled, mode = 'model' }: { traceEnabled: boolean; mode?: 'model' | 'cli' }) {
 const clock = { now: () => 1000 };
 let sequence = 0;
 const ids = { next: () => 'fixture-' + ++sequence };
 const start = Promise.withResolvers<StartRunRequest>();
 const recorded: RunEvent[] = [];
 const incidents: unknown[] = [];
 const trace = createAssistantTrace({ clock, exactSecrets: [], onFailure() {}, sink: { record() {} },
  observability: createNoopObservabilityPort({}), reporter: {
   describe() { throw new Error('Unexpected refusal display'); },
   record({ error }) { incidents.push(error); return { errorId: incidentId }; },
  } });
 const control: ReturnType<typeof createAgentControlClient> = {
  async start(input) { start.resolve(input); return { ok: true, value: { runId: input.runId, status: 'requested' } }; },
  async health() { return { ok: true, value: { protocolVersion: 1, runtime: 'available', ready: true } }; },
  async *events() {},
  async cancel() { throw new Error('Unexpected cancellation'); },
  async closeLiveChat() { throw new Error('Unexpected live chat close'); },
  async inventory() { throw new Error('Unexpected inventory request'); },
 };
 const persistence: AssistantRuns = {
  start: ({ launch }) => launch({ runId: 'fixture-run', conversationId: 'chat', mode, expiresAt: 10000 }),
  async record({ event }) { recorded.push(event); return success; },
  async events({ runId }) { return { ok: true, value: { runId, status: 'interrupted', events: recorded } }; },
  async context() { return { ok: true, value: { mode: 'local-sandbox' } }; },
  async initialize() { return success; },
 };
 const agent = createLocalAgent({ clock, ids, observer: { observe() {} }, randomToken: () => 'x'.repeat(64), persistence,
  control: () => control, trace: traceEnabled ? trace : undefined,
  effects: { async launch() { return { ok: true, value: { origin: 'http://127.0.0.1:32000', pid: 123, async stop() { return success; } } }; },
   runtime: { ids, env: {}, async fetch() { throw new Error('Unexpected fetch'); },
    deadline: { create: () => ({ signal: new AbortController().signal, dispose() {} }) } } },
 });
 expect(await agent.start({ serverUrl: 'http://127.0.0.1:31000' })).toEqual(success);
 expect(await agent.owner.start({ context, prompt: 'fixture' })).toEqual({ ok: true, value: {
  runId: 'fixture-run', status: 'pending', expiresAt: 10000, conversationId: 'chat', mode,
 } });
 const run = await start.promise;
 return { agent, run, incidents };
}

async function publishFailure({ agent, run, payload }: Awaited<ReturnType<typeof fixture>> & { payload: RunEvent['payload'] }) {
 const event: RunEvent = { protocolVersion: 1, eventId: 'terminal', sequence: 1, kind: 'error', runId: run.runId,
  correlationId: context.correlationId, traceId: context.traceId, payload };
 expect(await agent.callbacks.record({ grant: run.grant, event })).toEqual({ ok: true, value: { recorded: true } });
 expect(await agent.callbacks.record({ grant: run.grant, event })).toEqual({ ok: false, error: {
  code: 'expired', message: 'Run authority unavailable', retryable: false,
 } });
 const page = await agent.owner.events({ context, runId: run.runId, after: 0 });
 if (!page.ok) throw new Error(page.error.message);
 expect(page.value.events).toHaveLength(1);
 return page.value.events[0];
}

it.each([{ traceEnabled: true }, { traceEnabled: false }])('persists the terminal model failure when tracing is $traceEnabled', async ({ traceEnabled }) => {
 const f = await fixture({ traceEnabled });
 try {
  const trace = f.agent.modelTrace({ runId: f.run.runId });
  const selection = { model: 'model', provider: 'vendor', apiKey: 'fixture-api-key' };
  trace?.requesting(selection);
  trace?.failed({ error: { status: 413, vendorMessage: 'CSV too large' } });
  trace?.requesting(selection);
  trace?.failed({ error: { status: 503, vendorMessage: 'Provider temporarily unavailable' } });
  const event = await publishFailure({ ...f, payload: { code: 'unavailable', usage: { inputTokens: 2 } } });
  const detail = 'Provider temporarily unavailable (HTTP 503)';
  expect(event.payload).toEqual({ code: 'unavailable', detail, usage: { inputTokens: 2 } });
  expect(event.incidentId).toBe(traceEnabled ? incidentId : undefined);
  expect(f.incidents).toEqual(traceEnabled ? [Object.assign(new Error(detail), { code: 'unavailable' })] : []);
 } finally { await f.agent.stop({}); }
});

it.each([{ name: 'fails first', titleLast: false }, { name: 'starts and fails last', titleLast: true }])('names why the step failed when the title request $name', async ({ titleLast }) => {
 const f = await fixture({ traceEnabled: true });
 try {
  const selection = { model: 'model', provider: 'vendor', apiKey: 'fixture-api-key' };
  const fail = ({ title, vendorMessage }: { title: boolean; vendorMessage: string }) => {
   const trace = f.agent.modelTrace({ runId: f.run.runId, title });
   trace?.requesting(selection);
   trace?.failed({ error: { status: 503, vendorMessage } });
  };
  const requests = [{ title: true, vendorMessage: 'No title' }, { title: false, vendorMessage: 'Provider temporarily unavailable' }];
  for (const request of titleLast ? requests.toReversed() : requests) fail(request);
  const event = await publishFailure({ ...f, payload: { code: 'unavailable' } });
  expect(event.payload).toEqual({ code: 'unavailable', detail: 'Provider temporarily unavailable (HTTP 503)' });
 } finally { await f.agent.stop({}); }
});

it('does not blame a failed title request for a turn that failed elsewhere', async () => {
 const f = await fixture({ traceEnabled: true });
 try {
  const trace = f.agent.modelTrace({ runId: f.run.runId, title: true });
  trace?.requesting({ model: 'model', provider: 'vendor', apiKey: 'fixture-api-key' });
  trace?.failed({ error: { vendorMessage: 'No title' } });
  const event = await publishFailure({ ...f, payload: { code: 'unavailable', detail: 'Disconnected fixture-api-key' } });
  // The key the title used is still masked.
  expect(event.payload).toEqual({ code: 'unavailable', detail: 'Disconnected [REDACTED:exact_secret]' });
 } finally { await f.agent.stop({}); }
});

it('persists CLI error details with the run bearer redacted and the category intact', async () => {
 const f = await fixture({ traceEnabled: true, mode: 'cli' });
 try {
  const event = await publishFailure({ ...f, payload: { code: 'unavailable', category: 'cli_failed', detail: 'Usage limit reached for ' + f.run.runBearer } });
  const detail = 'Usage limit reached for [REDACTED:exact_secret]';
  expect(event.payload).toEqual({ code: 'unavailable', category: 'cli_failed', detail });
  expect(event.incidentId).toBe(incidentId);
  expect(f.incidents).toEqual([Object.assign(new Error(detail), { code: 'cli_failed' })]);
 } finally { await f.agent.stop({}); }
});

it.each([{ mode: 'model' }, { mode: 'cli' }] as const)('masks contact data before persisting $mode failures', async ({ mode }) => {
 const f = await fixture({ traceEnabled: false, mode });
 try {
  const detail = 'Contact person@example.test at (415) 555-0123 or +44 20 7946 0958.';
  const expected = 'Contact [REDACTED:email] at [REDACTED:phone] or [REDACTED:phone].';
  if (mode === 'model') f.agent.modelTrace({ runId: f.run.runId })?.failed({ error: { vendorMessage: detail } });
  const payload: RunEvent['payload'] = mode === 'model' ? { code: 'unavailable' } : { code: 'unavailable', category: 'cli_failed', detail };
  const event = await publishFailure({ ...f, payload });
  expect(event.payload).toMatchObject({ detail: expected });
 } finally { await f.agent.stop({}); }
});

it('records why a tool call failed once, in the AI trace that keeps its error row', () => {
 const errors: unknown[] = [];
 const kept: unknown[] = [];
 const trace = createAssistantTrace({ clock: { now: () => 1000 }, exactSecrets: [], onFailure() {}, sink: { keepsErrorText: true, record(event) { kept.push(event); } },
  observability: createNoopObservabilityPort({}), reporter: {
   describe() { throw new Error('Unexpected refusal display'); },
   record({ error }) { errors.push(error); return { errorId: incidentId }; },
  } });
 const run = trace.start({ runId: 'run', context, conversationId: 'chat', prompt: 'fixture', bearer: 'fixture-bearer' });
 const event = { protocolVersion: 1 as const, sequence: 1, runId: 'run', correlationId: context.correlationId, traceId: context.traceId };
 run.observe({ ...event, eventId: 'call', kind: 'tool_requested',
  payload: { type: 'tool_requested', call: { operationId: 'operation', name: 'om_status', input: {} } } });
 run.observe({ ...event, eventId: 'result', sequence: 2, kind: 'tool_result', payload: { type: 'tool_result', operationId: 'operation',
  result: { status: 'failed', error: { code: 'unavailable', message: 'OM tool call failed.' } } } });
 expect(errors).toEqual([]);
 expect(kept).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'tool_call', isError: true, errorClass: 'om_status:unavailable',
  errorText: 'om_status failed (unavailable): OM tool call failed.' })]));
});


it('forgets a recovered failure before saving an unrelated interruption', async () => {
 const f = await fixture({ traceEnabled: true });
 try {
  const trace = f.agent.modelTrace({ runId: f.run.runId });
  const selection = { model: 'model', provider: 'vendor', apiKey: 'fixture-api-key' };
  trace?.requesting(selection);
  trace?.failed({ error: { status: 429, vendorMessage: 'retry fixture-api-key' } });
  trace?.requesting(selection);
  trace?.usage({ usage: { inputTokens: 1 } });
  const event = await publishFailure({ ...f, payload: { code: 'unavailable', detail: 'Disconnected fixture-api-key' } });
  expect(event.payload).toEqual({ code: 'unavailable', detail: 'Disconnected [REDACTED:exact_secret]' });
 } finally { await f.agent.stop({}); }
});
