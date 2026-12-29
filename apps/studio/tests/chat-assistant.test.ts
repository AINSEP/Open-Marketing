/** Written-only streaming/history/cancellation regressions using fixture transports. */
import { expect, it } from 'vitest';
import type { A2uiSurfacePayload, RunEvent } from '@open-marketing/contracts';
import { createChatSession } from '../src/features/chat-run/index.js';
import { createHttpStudioApi, createSampleStudioApi, parseStudioEvent } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

function event(required: { sequence: number; kind?: RunEvent['kind']; payload?: RunEvent['payload'] }): RunEvent {
 return { protocolVersion: 1, eventId: 'e-' + required.sequence, runId: 'run', sequence: required.sequence, correlationId: 'correlation', traceId: 'trace',
  kind: required.kind ?? 'delta', payload: required.payload ?? { text: 'a' } };
}
function fixture(required: { api?: Partial<StudioApiPort> } = {}) {
 const host = testRuntime();
 const api: StudioApiPort = { ...createSampleStudioApi({ runtime: host.runtime }),
  async start() { return { ok: true, value: { runId: 'run', conversationId: 'chat', mode: 'model', status: 'pending', expiresAt: 301000 } }; },
  ...required.api };
 const session = createChatSession({ api, runtime: host.runtime, async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
 return { host, api, session };
}
it('rejects malformed display payloads as typed failures without throwing', () => {
 const payloads: RunEvent['payload'][] = [
  { type: 'message', message: { id: 'reply', role: 'assistant', text: 42 } },
  { type: 'confirmation', card: {} },
  { type: 'tool_result', operationId: 'operation', result: { status: 'failed', error: { code: 'forbidden', message: 'Untrusted diagnostic' } } },
  { type: 'tool_result', operationId: 'operation', result: { status: 'failed', error: { code: 'vendor_error', message: 'OM tool call failed.' } } },
 ];
 for (const payload of payloads) {
  expect(parseStudioEvent({ input: event({ sequence: 1, payload }) })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
 }
});
it('streams beyond 1,000 events, deduplicates repeated deltas and accumulates one assistant message', async () => {
 const f = fixture({ api: { async *events() {
  yield { ok: true, value: event({ sequence: 1, kind: 'started', payload: {} }) };
  for (let sequence = 2; sequence <= 1201; sequence++) {
   const delta = event({ sequence }); yield { ok: true, value: delta }; yield { ok: true, value: delta };
  }
  yield { ok: true, value: event({ sequence: 1202, kind: 'ended', payload: {} }) };
 } } });
 await f.session.send({ text: 'fixture' });
 expect(f.session.getSnapshot().status).toBe('complete');
 expect(f.session.getSnapshot().messages.filter(message => message.role === 'assistant')).toEqual([{ id: 'run-reply', role: 'assistant', text: 'a'.repeat(1200) }]);
 expect(f.host.pending()).toBe(0); f.session.dispose();
});
it('accepts 8,192 unique events including the terminal slot and rejects event 8,193', async () => {
 const accepted = fixture({ api: { async *events() {
  yield { ok: true, value: event({ sequence: 1, kind: 'started', payload: {} }) };
  for (let sequence = 2; sequence < 8192; sequence++) yield { ok: true, value: event({ sequence, payload: { text: '' } }) };
  yield { ok: true, value: event({ sequence: 8192, kind: 'ended', payload: {} }) };
 } } });
 await accepted.session.send({ text: 'fixture' }); expect(accepted.session.getSnapshot().status).toBe('complete'); accepted.session.dispose();
 const exceeded = fixture({ api: { async *events() {
  for (let sequence = 1; sequence <= 8193; sequence++) yield { ok: true, value: event({ sequence, payload: { text: '' } }) };
 } } });
 await exceeded.session.send({ text: 'fixture' }); expect(exceeded.session.getSnapshot().status).toBe('unavailable');
 expect(exceeded.session.getSnapshot().notice).toContain('Event limit reached'); exceeded.session.dispose();
}, 20000);
it('rejects conflicting replay, a cursor gap and a changed trace identity', async () => {
 for (const second of [event({ sequence: 1, payload: { text: 'changed' } }), event({ sequence: 3 }), { ...event({ sequence: 2 }), traceId: 'foreign' }]) {
  const f = fixture({ api: { async *events() { yield { ok: true, value: event({ sequence: 1 }) }; yield { ok: true, value: second }; } } });
  await f.session.send({ text: 'fixture' }); expect(f.session.getSnapshot().status).toBe('unavailable');
  expect(f.session.getSnapshot().messages.at(-1)?.text).toBe('a'); f.session.dispose();
 }
});
it('loads a saved conversation and passes its identity into the next shared run', async () => {
 const requests: unknown[] = [];
 const f = fixture({ api: {
  async conversations() { return { ok: true, value: { items: [{ conversationId: 'chat', title: 'Saved chat', createdAt: 1000, updatedAt: 1000 }], cursor: null } }; },
  async settings() { return { ok: true, value: { settings: { mode: 'sandbox', model: 'claude-sonnet-5-5', connectionId: null }, ready: true, status: 'sandbox' } }; },
  async conversation() { return { ok: true, value: { conversation: { conversationId: 'chat', title: 'Saved chat', createdAt: 1000, updatedAt: 1000 }, messages: [{ id: 'saved', role: 'assistant', text: 'Saved answer' }], cursor: null } }; },
  async start(input) { requests.push(input.conversationId); return { ok: true, value: { runId: 'run', conversationId: input.conversationId, status: 'pending', mode: 'sandbox', expiresAt: 301000 } }; },
  async *events() { yield { ok: true, value: event({ sequence: 1, kind: 'ended', payload: {} }) }; },
 } });
 await f.session.refresh(); expect(f.session.getSnapshot().conversations[0].title).toBe('Saved chat');
 await f.session.selectConversation({ conversationId: 'chat' }); expect(f.session.getSnapshot().messages[0].text).toBe('Saved answer');
 await f.session.send({ text: 'continue' }); expect(requests).toEqual(['chat']);
 await f.session.newConversation(); expect(f.session.getSnapshot().conversationId).toBeNull(); expect(f.session.getSnapshot().messages).toEqual([]); f.session.dispose();
});
it('restores a chart from the saved conversation with its original surface identity', async () => {
 const surfaceId = 'saved-chart';
 const surface: A2uiSurfacePayload = { type: 'a2ui', version: 'v1.0', surfaceId, runId: 'original-run',
  invocationId: 'original-invocation', frontendSessionId: 'original-session', messages: [
   { version: 'v1.0', createSurface: { surfaceId, catalogId: 'lab', dataModel: {} } },
   { version: 'v1.0', updateComponents: { surfaceId, components: [{ id: 'root', component: 'chart.spec',
    spec: { kind: 'bar', categoryKey: 'stage', series: [{ key: 'clicks' }], data: [{ stage: 'Search', clicks: 12 }] } }] } },
  ] };
 const f = fixture({ api: { async conversation() { return { ok: true, value: {
  conversation: { conversationId: 'chat', title: 'Saved chat', createdAt: 1000, updatedAt: 1000 },
  messages: [{ id: 'saved', role: 'assistant', text: 'Here is the chart.', runId: surface.runId }],
  surfaces: [surface], cursor: null,
 } }; } } });
 try {
  await f.session.selectConversation({ conversationId: 'chat' });
  expect(f.session.getSnapshot().surfaces).toEqual([surface]);
 } finally { f.session.dispose(); }
});

it('displays actual tool completion and resolves a run-bound inline card', async () => {
 const f = fixture(); const snapshot = await f.api.snapshot({}); if (!snapshot.ok) throw new Error('Fixture snapshot unavailable');
 const card = snapshot.value.cards[0];
 const source: Partial<StudioApiPort> = { async *events() {
  yield { ok: true, value: event({ sequence: 1, kind: 'tool_requested', payload: { type: 'tool_requested', call: { name: 'fixture_tool', input: {}, operationId: card.operationId } } }) };
  yield { ok: true, value: event({ sequence: 2, kind: 'tool_requested', payload: { type: 'confirmation', card } }) };
  yield { ok: true, value: event({ sequence: 3, kind: 'tool_result', payload: { type: 'tool_result', operationId: card.operationId, result: { status: 'completed', output: { saved: true } } } }) };
  yield { ok: true, value: event({ sequence: 4, kind: 'tool_result', payload: { type: 'confirmation_resolved', operationId: card.operationId, cardId: card.cardId, status: 'completed' } }) };
  yield { ok: true, value: event({ sequence: 5, kind: 'ended', payload: {} }) };
 } };
 const run = fixture({ api: source }); await run.session.send({ text: 'fixture' });
 expect(run.session.getSnapshot().tools).toEqual([{ operationId: card.operationId, name: 'fixture_tool', status: 'completed' }]);
 expect(run.session.getSnapshot().cards).toEqual([]); run.session.dispose(); f.session.dispose();
});
it('a replayed OM tool failure finishes the matching Studio row once', async () => {
 const refused = event({ sequence: 2, kind: 'tool_result', payload: { type: 'tool_result', operationId: 'operation',
  result: { status: 'failed', error: { code: 'forbidden', message: 'OM tool call failed.' } } } });
 const run = fixture({ api: { async *events() {
  yield { ok: true, value: event({ sequence: 1, kind: 'tool_requested', payload: {
   type: 'tool_requested', call: { name: 'fixture_tool', input: {}, operationId: 'operation' },
  } }) };
  yield { ok: true, value: refused };
  yield { ok: true, value: refused };
  yield { ok: true, value: event({ sequence: 3, payload: { text: 'The answer continues.' } }) };
  yield { ok: true, value: event({ sequence: 4, kind: 'ended', payload: {} }) };
 } } });
 const displayed: import('@jini-ai/chat').AgentEvent[] = [];
 const done = Promise.withResolvers<void>();
 try {
  await run.session.transport.startRun({ history: [{ id: 'user', role: 'user', content: 'fixture' }], signal: new AbortController().signal },
   { onEvent: value => displayed.push(value), onError: error => done.reject(error), onDone: () => done.resolve() });
  await done.promise;
  expect(displayed.filter(value => value.kind === 'tool_result')).toEqual([
   { kind: 'tool_result', toolUseId: 'operation', content: 'OM tool call failed.', isError: true },
  ]);
  expect(run.session.getSnapshot().tools).toEqual([{ operationId: 'operation', name: 'fixture_tool', status: 'failed' }]);
  expect(run.session.getSnapshot().status).toBe('complete');
 } finally { run.session.dispose(); }
});
it('Stop voids run cards and ignores late success after server cancellation', async () => {
 const f = fixture(); const snapshot = await f.api.snapshot({}); if (!snapshot.ok) throw new Error('Fixture snapshot unavailable');
 const card = snapshot.value.cards[0]; let cancellations = 0;
 const entered = Promise.withResolvers<void>();
 const run = fixture({ api: {
  async *events(input) {
   yield { ok: true, value: event({ sequence: 1, kind: 'tool_requested', payload: { type: 'confirmation', card } }) };
   entered.resolve(); await new Promise<void>(resolve => input.signal.addEventListener('abort', () => resolve(), { once: true }));
   yield { ok: true, value: event({ sequence: 2, kind: 'ended', payload: {} }) };
  },
  async cancel(input) { cancellations++; return { ok: true, value: { runId: input.runId, status: 'cancelled' } }; },
 } });
 const sending = run.session.send({ text: 'fixture' }); await entered.promise; expect(run.session.getSnapshot().cards).toHaveLength(1);
 await run.session.cancel(); await sending; expect(cancellations).toBe(1); expect(run.session.getSnapshot().cards).toEqual([]);
 expect(run.session.getSnapshot().status).toBe('cancelled'); run.session.dispose(); f.session.dispose();
});

it('an authoritative cancelled card clears its pending tool row without claiming completion', async () => {
 const f = fixture(); const snapshot = await f.api.snapshot({}); if (!snapshot.ok) throw new Error('Fixture snapshot unavailable');
 const card = snapshot.value.cards[0];
 const run = fixture({ api: { async *events() {
  yield { ok: true, value: event({ sequence: 1, kind: 'tool_requested', payload: { type: 'tool_requested', call: { name: 'fixture_write', input: {}, operationId: card.operationId } } }) };
  yield { ok: true, value: event({ sequence: 2, kind: 'tool_result', payload: { type: 'tool_result', operationId: card.operationId, result: { status: 'pending', operationId: card.operationId, cardId: card.cardId } } }) };
  yield { ok: true, value: event({ sequence: 3, kind: 'tool_requested', payload: { type: 'confirmation', card } }) };
  yield { ok: true, value: event({ sequence: 4, kind: 'tool_result', payload: { type: 'confirmation_resolved', operationId: card.operationId, cardId: card.cardId, status: 'cancelled' } }) };
  yield { ok: true, value: event({ sequence: 5, kind: 'error', payload: { code: 'cancelled' } }) };
 } } });
 await run.session.send({ text: 'fixture' });
 expect(run.session.getSnapshot().cards).toEqual([]);
 expect(run.session.getSnapshot().tools).toEqual([{ name: 'fixture_write', operationId: card.operationId, status: 'cancelled' }]);
 run.session.dispose(); f.session.dispose();
});
it('HTTP polling requests incremental cursors and validates actual agent envelopes', async () => {
 const host = testRuntime(); const paths: string[] = [];
 const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:31000', runtime: { ...host.runtime, timers: { ...host.runtime.timers, async wait() {} } }, observer: { observe() {} },
  async fetch(url) {
   const path = new URL(String(url)).pathname + new URL(String(url)).search; paths.push(path);
   if (path.endsWith('after=0')) return Response.json({ ok: true, value: { runId: 'run', status: 'running', events: [event({ sequence: 1 })] } });
   return Response.json({ ok: true, value: { runId: 'run', status: 'completed', events: [event({ sequence: 2, kind: 'ended', payload: {} })] } });
  } });
 const events: RunEvent[] = [];
 for await (const result of api.events({ runId: 'run', after: 0, signal: new AbortController().signal })) { if (!result.ok) throw new Error(result.error.message); events.push(result.value); }
 expect(paths).toEqual(['/api/runs/run/events?after=0', '/api/runs/run/events?after=1']); expect(events.map(item => item.kind)).toEqual(['delta', 'ended']); expect(host.pending()).toBe(0);
});
it('HTTP rejects an entire malformed/foreign page before displaying any event', async () => {
 const host = testRuntime();
 const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:31000', runtime: host.runtime, observer: { observe() {} }, async fetch() {
  return Response.json({ ok: true, value: { runId: 'run', status: 'completed', events: [event({ sequence: 1 }), { ...event({ sequence: 2, kind: 'ended', payload: {} }), runId: 'foreign' }] } });
 } });
 const results = []; for await (const result of api.events({ runId: 'run', after: 0, signal: new AbortController().signal })) results.push(result);
 expect(results).toHaveLength(1); expect(results[0]).toMatchObject({ ok: false, error: { code: 'protocol_mismatch' } }); expect(host.pending()).toBe(0);
});
it('HTTP polling reports a failed interval and silently ends an owner-cancelled interval', async () => {
 for (const cancel of [false, true]) {
  const host = testRuntime(); const controller = new AbortController(); let calls = 0;
  const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:31000', observer: { observe() {} },
   runtime: { ...host.runtime, timers: { ...host.runtime.timers, async wait() { if (cancel) controller.abort(); throw new Error('Fixture interval interrupted'); } } },
   async fetch() { calls++; return Response.json({ ok: true, value: { runId: 'run', status: 'running', events: [event({ sequence: 1 })] } }); } });
  const results = []; for await (const result of api.events({ runId: 'run', after: 0, signal: controller.signal })) results.push(result);
  expect(results[0]).toEqual({ ok: true, value: event({ sequence: 1 }) });
  expect(results.slice(1)).toEqual(cancel ? [] : [{ ok: false, error: { code: 'unavailable', message: 'Run polling interrupted', retryable: false } }]);
  expect(calls).toBe(1); expect(host.pending()).toBe(0);
 }
});
it('a follow-up run shows only its own surfaces, not the earlier reply\'s chart again', async () => {
 const host = testRuntime(); let runs = 0;
 const surface = { type: 'a2ui' as const, surfaceId: 'chart', invocationId: 'invocation', runId: 'run-1', frontendSessionId: 'frontend', version: 'v1.0' as const, messages: [{ createSurface: { surfaceId: 'chart', catalogId: 'basic', theme: {} } }] };
 const api: StudioApiPort = { ...createSampleStudioApi({ runtime: host.runtime }),
  async start() { runs += 1; return { ok: true, value: { runId: 'run-' + runs, conversationId: 'chat', mode: 'model', status: 'pending', expiresAt: 301000 } }; },
  async *events(input) {
   if (input.runId === 'run-1') yield { ok: true, value: { ...event({ sequence: 1, payload: surface }), runId: 'run-1' } };
   yield { ok: true, value: { ...event({ sequence: 2, kind: 'ended', payload: {} }), runId: input.runId } };
  } };
 const session = createChatSession({ api, runtime: host.runtime, frontendSessionId: () => 'frontend', async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
 const replySlots = async ({ text }: { text: string }) => {
  const done = Promise.withResolvers<import('@jini-ai/chat').AgentEvent[]>();
  await session.transport.startRun({ history: [{ id: text, role: 'user', content: text }], signal: new AbortController().signal }, { onEvent() {}, onError() {}, onDone: done.resolve });
  return (await done.promise).filter(value => value.kind === 'ext' && value.name === 'a2ui');
 };
 try {
  expect(await replySlots({ text: 'chart' })).toEqual([{ kind: 'ext', name: 'a2ui', data: { id: 'run-1:chart' } }]);
  expect(await replySlots({ text: 'thanks' })).toEqual([]);
  expect(session.getSnapshot().surfaces.map(item => item.surfaceId)).toEqual(['chart']);
 } finally { session.dispose(); }
});
it('HTTP polling stops at the unique event cap without waiting or fetching again', async () => {
 const host = testRuntime(); let calls = 0;
 const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:31000', runtime: host.runtime, observer: { observe() {} },
  async fetch() { calls++; return Response.json({ ok: true, value: { runId: 'run', status: 'running', events: [event({ sequence: 8192 })] } }); } });
 const results = []; for await (const result of api.events({ runId: 'run', after: 8191, signal: new AbortController().signal })) results.push(result);
 expect(results).toEqual([{ ok: true, value: event({ sequence: 8192 }) }, { ok: false, error: { code: 'limit_exceeded', message: 'Run event limit exceeded', retryable: false } }]);
 expect(calls).toBe(1); expect(host.pending()).toBe(0);
});

it('Jini slots receive both run and frontend updates once per identity; resolution removes the live card', async () => {
 const seed = fixture(); const snapshot = await seed.api.snapshot({}); if (!snapshot.ok) throw new Error('Missing fixture');
 const card = snapshot.value.cards[0], entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
 const host = testRuntime();
 const surface = { type: 'a2ui' as const, surfaceId: 'surface', invocationId: 'invocation', runId: 'run', frontendSessionId: 'frontend', version: 'v1.0' as const, messages: [{ createSurface: { surfaceId: 'surface', catalogId: 'basic', theme: {} } }] };
 const api = { ...seed.api, async *events() {
  yield { ok: true as const, value: event({ sequence: 1, payload: surface }) };
  entered.resolve(); await release.promise;
  yield { ok: true as const, value: event({ sequence: 2, payload: { type: 'confirmation', card } }) };
  yield { ok: true as const, value: event({ sequence: 3, payload: { type: 'confirmation_resolved', cardId: card.cardId, operationId: card.operationId, status: 'completed' } }) };
  yield { ok: true as const, value: event({ sequence: 4, kind: 'ended', payload: {} }) };
 } };
 const session = createChatSession({ api, runtime: host.runtime, frontendSessionId: () => 'frontend', async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
 const displayed: import('@jini-ai/chat').AgentEvent[] = [];
 try {
  await session.transport.startRun({ history: [{ id: 'user', role: 'user', content: 'fixture' }], signal: new AbortController().signal }, { onEvent: value => displayed.push(value), onError() {}, onDone: () => done.resolve() });
  await entered.promise;
  session.receiveSurface({ input: { ...surface, surfaceId: 'frontend-surface' } });
  session.receiveSurface({ input: { ...surface, runId: 'foreign', surfaceId: 'rejected' } });
  session.receiveSurface({ input: surface });
  session.addSurfaceApproval({ runId: 'run', card });
  expect(displayed.filter(value => value.kind === 'ext' && value.name === 'a2ui')).toHaveLength(2);
  expect(displayed.filter(value => value.kind === 'ext' && value.name === 'om.approval')).toHaveLength(1);
  release.resolve(); await done.promise;
  expect(session.getSnapshot().cards).toEqual([]);
  expect(displayed.filter(value => value.kind === 'ext' && value.name === 'om.approval')).toHaveLength(1);
 } finally { release.resolve(); session.dispose(); seed.session.dispose(); }
});

it.each(['ended', 'cancelled'] as const)('renders the last piece when a run is %s immediately after replay', async kind => {
 const first = event({ sequence: 2, payload: { text: 'A split wor' } });
 const f = fixture({ api: { async *events() {
  yield { ok: true, value: event({ sequence: 1, kind: 'started', payload: {} }) };
  yield { ok: true, value: first };
  // A reconnect can replay the last acknowledged event.
  yield { ok: true, value: first };
  yield { ok: true, value: event({ sequence: 3, payload: { text: 'd is intact.' } }) };
  yield { ok: true, value: event({ sequence: 4, kind, payload: {} }) };
 } } });
 try {
  await f.session.send({ text: 'fixture' });
  expect(f.session.getSnapshot().messages.at(-1)?.text).toBe('A split word is intact.');
 } finally { f.session.dispose(); }
});
