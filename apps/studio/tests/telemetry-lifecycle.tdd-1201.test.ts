import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { ObservabilityPort, OperationTrackingOutcome } from '@jini-ai/core/contracts/observability';
import type { ApprovalResponse, CaptureEvent, Outcome } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { createSampleStudioApi, instrumentStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort, StudioTrace } from '../src/shared/api/index.js';
import { sampleCards } from '../src/shared/api/sample-data.js';
import { testRuntime } from './support/runtime.js';

const recorded = { ok: true, value: { status: 'recorded' } } as const;
const refusal = { ok: false, error: { code: 'forbidden', message: 'Fixture frame refused', retryable: false } } as const;
const frame = { ok: true, value: { protocolVersion: 1, eventId: 'fixture-run-1', runId: 'fixture-run',
  sequence: 1, correlationId: 'fixture-correlation', traceId: 'fixture-trace', kind: 'ended',
  payload: { type: 'status', text: 'Fixture reply complete' } } } as const;

function fixture(required: { decorate?: (api: StudioApiPort) => StudioApiPort } = {}) {
  const { runtime } = testRuntime();
  const raw = createSampleStudioApi({ runtime });
  const response: ApprovalResponse = { cardId: 'sample-spend', operationId: 'sample-launch-01', argumentsDigest: sampleCards({ clock: runtime.clock })[1].argumentsDigest,
    choice: 'allow' };
  const completed: (OperationTrackingOutcome & { name: string; requestId?: string | number })[] = [];
  const observability: ObservabilityPort = { ...createNoopObservabilityPort({}),
    trackOperation({ name, attributes }) {
      if (!name.startsWith('api.')) throw new Error('Unexpected operation tracking scope');
      return { run: fn => fn(), end(result) { completed.push({ ...result, name, requestId: attributes?.requestId }); } };
    },
  };
  const observed = instrumentStudioApi({ api: required.decorate?.(raw) ?? raw, runtime, observability });
  const click = () => observed.runtime.track({ name: 'approval.clicked' }, {
    properties: { cardId: response.cardId, operationId: response.operationId, choice: response.choice, durationMs: 12 },
  });
  return { ...observed, raw, response, click, completed };
}

function end(required: { route: string; outcome: string; id: string }) {
  return { name: 'api.' + required.route, outcome: required.outcome, failed: required.outcome !== 'recorded', requestId: required.id };
}

it('T01 applies the matching click trace exactly once across repeated approvals', async () => {
  const traces: StudioTrace[] = [];
  const f = fixture({ decorate: raw => ({ ...raw, async approve(input) {
    const result = await raw.approve(input);
    if (input.trace && result.ok) traces.push(input.trace);
    return result;
  } }) });
  f.click();
  expect(await f.api.approve({ response: f.response })).toEqual(recorded);
  expect(await f.api.approve({ response: f.response })).toEqual(recorded);
  expect(traces).toEqual([{ correlationId: 'test-1', traceId: 'test-2' }, { correlationId: 'test-3', traceId: 'test-4' }]);
  expect(f.completed).toEqual([end({ route: 'approve', outcome: 'recorded', id: 'test-1' }), end({ route: 'approve', outcome: 'recorded', id: 'test-3' })]);
});

it('T02 gives an approval with a mismatched choice a fresh trace and consumes the stale click', async () => {
  const f = fixture();
  f.click();
  expect(await f.api.approve({ response: { ...f.response, choice: 'cancel' } })).toEqual(recorded);
  const conflict = await f.api.approve({ response: f.response });
  expect(conflict).toEqual({ ok: false, error: { code: 'conflict', message: 'Sample card already has a different choice', retryable: false } });
  expect(f.completed).toEqual([end({ route: 'approve', outcome: 'recorded', id: 'test-3' }), end({ route: 'approve', outcome: 'conflict', id: 'test-5' })]);
});

it('T03 keeps the timeout as the sole terminal telemetry outcome when approval resolves late', async () => {
  const gate = Promise.withResolvers<void>();
  const f = fixture({ decorate: raw => ({ ...raw, async approve(input) {
    await gate.promise;
    return raw.approve(input);
  } }) });
  const controller = new AbortController();
  const pending = f.api.approve({ response: f.response, signal: controller.signal });
  controller.abort('timeout');
  expect(f.completed).toEqual([end({ route: 'approve', outcome: 'timeout', id: 'test-1' })]);
  gate.resolve();
  expect(await pending).toEqual(recorded);
  expect(f.completed).toEqual([end({ route: 'approve', outcome: 'timeout', id: 'test-1' })]);
  expect(await f.raw.recentEvents!({})).toEqual({ ok: true, value: { items: [{
    kind: 'error', name: 'approval.submit_failed', at: 1000, cardId: f.response.cardId, operationId: f.response.operationId,
    correlationId: 'test-1', traceId: 'test-2', errorCode: 'timeout',
  }] } });
});

it('T04 preserves a thrown approval error and its successful retry while recording a fixed code', async () => {
  const exception = new Error('opaque adapter failure');
  let refuse = true;
  const f = fixture({ decorate: raw => ({ ...raw, async approve(input) {
    if (!refuse) return raw.approve(input);
    if (input.response.cardId !== 'sample-spend' || input.response.choice !== 'allow') throw new Error('Unexpected approval');
    throw exception;
  } }) });
  await expect(f.api.approve({ response: f.response })).rejects.toBe(exception);
  refuse = false;
  expect(await f.api.approve({ response: f.response })).toEqual(recorded);
  expect(await f.raw.recentEvents!({})).toEqual({ ok: true, value: { items: [{
    kind: 'error', name: 'approval.submit_failed', at: 1000, cardId: f.response.cardId, operationId: f.response.operationId,
    correlationId: 'test-1', traceId: 'test-2', errorCode: 'unavailable',
  }] } });
});

function streamInput() {
  return { runId: 'fixture-run', after: 0, signal: new AbortController().signal };
}

async function readFrames(required: { api: StudioApiPort }) {
  const values = [];
  for await (const value of required.api.events(streamInput())) values.push(value);
  return values;
}

it('T05 preserves frames after a refused frame while recording a failed stream result', async () => {
  const f = fixture({ decorate: raw => ({ ...raw, async *events(input) {
    if (input.runId !== 'fixture-run' || input.after !== 0) throw new Error('Unexpected stream identity');
    yield refusal;
    yield frame;
  } }) });
  expect(await readFrames({ api: f.api })).toEqual([refusal, frame]);
  expect(f.completed).toEqual([end({ route: 'events', outcome: 'forbidden', id: 'test-1' })]);
});

it('T06 propagates the original stream exception and finishes a successful retry', async () => {
  const exception = new Error('Fixture stream closed');
  let disconnected = true;
  const f = fixture({ decorate: raw => ({ ...raw, async *events(input) {
    if (input.runId !== 'fixture-run' || input.after !== 0) throw new Error('Unexpected stream identity');
    if (disconnected) throw exception;
    yield frame;
  } }) });
  await expect(readFrames({ api: f.api })).rejects.toBe(exception);
  disconnected = false;
  expect(await readFrames({ api: f.api })).toEqual([frame]);
  expect(f.completed).toEqual([end({ route: 'events', outcome: 'unavailable', id: 'test-1' }), end({ route: 'events', outcome: 'recorded', id: 'test-3' })]);
});

it('T07 drops excess capture work and admits the next event when a slot is released by rejection', async () => {
  const pending = Promise.withResolvers<Outcome<{ status: 'recorded' }>>();
  const f = fixture({ decorate: raw => ({ ...raw, captureEvent(input) {
    if (input.event.name !== 'screen.viewed') throw new Error('Unexpected event');
    return input.event.screen === 'settings' ? pending.promise : raw.captureEvent!(input);
  } }) });
  for (let index = 0; index < 4; index++) f.runtime.track({ name: 'screen.viewed' }, { properties: { screen: 'settings' } });
  f.runtime.track({ name: 'screen.viewed' }, { properties: { screen: 'campaigns' } });
  expect(await f.raw.recentEvents!({})).toEqual({ ok: true, value: { items: [] } });
  pending.reject(new Error('Fixture capture failed'));
  await Promise.resolve();
  f.runtime.track({ name: 'screen.viewed' }, { properties: { screen: 'creative' } });
  expect(await f.raw.recentEvents!({})).toEqual({ ok: true, value: { items: [
    { kind: 'product', name: 'screen.viewed', at: 1000, screen: 'creative' },
  ] } });
});

it('T08 stores only the subsequent valid event when a diagnostic carries an extra field', async () => {
  const received: CaptureEvent[] = [];
  const f = fixture({ decorate: raw => ({ ...raw, async captureEvent(input) {
    received.push(input.event);
    return raw.captureEvent!(input);
  } }) });
  const tainted = { screen: 'settings', userText: 'private diagnostic fixture' } as const;
  f.runtime.track({ name: 'screen.viewed' }, { properties: tainted });
  f.runtime.track({ name: 'screen.viewed' }, { properties: { screen: 'creative' } });
  const item = { kind: 'product', name: 'screen.viewed', at: 1000, screen: 'creative' };
  expect(received).toEqual([item]);
  expect(await f.raw.recentEvents!({})).toEqual({ ok: true, value: { items: [item] } });
});

it('T09 preserves the add-on port receiver, return value and scoped operation identity', async () => {
  const f = fixture({ decorate: raw => {
    const owner: NonNullable<StudioApiPort['addons']> = { ...raw.addons!, async list(input) {
      if (this !== owner || input.query.kind !== 'agent-plugin' || input.query.limit !== 1) throw new Error('Unexpected list contract');
      return raw.addons!.list(input);
    } };
    return { ...raw, addons: owner };
  } });
  const args = { query: { kind: 'agent-plugin', limit: 1 } } as const;
  await expect(f.api.addons!.list(args)).resolves.toEqual(await f.raw.addons!.list(args));
  expect(f.completed).toEqual([end({ route: 'addons.list', outcome: 'recorded', id: 'test-1' })]);
});

it('T10 records owner cancellation without converting its reason to a timeout', async () => {
  const f = fixture();
  const abort = new AbortController();
  const operation = f.api.approve({ response: f.response, signal: abort.signal });
  abort.abort('owner');
  await operation;
  expect(await f.raw.recentEvents!({})).toEqual({ ok: true, value: { items: [{
    kind: 'error', name: 'approval.submit_failed', at: 1000, cardId: f.response.cardId, operationId: f.response.operationId,
    correlationId: 'test-1', traceId: 'test-2', errorCode: 'cancelled',
  }] } });
});

it('T11 keeps diagnostic reads and writes on the uninstrumented port', async () => {
  const f = fixture();
  const event = { kind: 'product', name: 'screen.viewed', at: 1000, screen: 'creative' } as const;
  expect(await f.api.captureEvent!({ event })).toEqual(recorded);
  expect(await f.api.recentEvents!({})).toEqual({ ok: true, value: { items: [event] } });
  const snapshot = await f.api.snapshot({});
  expect(snapshot.ok && snapshot.value.workspace).toBe('Ritual Studio');
  expect(f.completed).toEqual([end({ route: 'snapshot', outcome: 'recorded', id: 'test-1' })]);
});

it('T12 preserves an absent add-on capability on a working API', async () => {
  const f = fixture({ decorate: api => ({ ...api, addons: undefined }) });
  const snapshot = await f.api.snapshot({});
  expect(snapshot.ok && snapshot.value.workspace).toBe('Ritual Studio');
  expect(f.api.addons).toBeUndefined();
});
