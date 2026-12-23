/** Shared transport contract: memory API and injected HTTP fixtures; no vendor calls. */
import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent, RunHandlers } from '@jini-ai/chat';
import type { RunEvent } from '@open-marketing/contracts';
import { createChatSession } from '../src/features/chat-run/index.js';
import { createHttpStudioApi, createSampleStudioApi } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

function event({ sequence, kind = 'delta', text = 'Hello' }: { sequence: number; kind?: RunEvent['kind']; text?: string }): RunEvent {
  return { protocolVersion: 1, eventId: 'e-' + sequence, runId: 'run', sequence, correlationId: 'correlation', traceId: 'trace', kind,
    payload: kind === 'delta' ? { text } : kind === 'error' ? { code: 'unavailable' } : {} };
}
function recorder() {
  const events: AgentEvent[] = [], statuses: unknown[] = [], errors: string[] = [], done = Promise.withResolvers<void>(); let completions = 0;
  const handlers: RunHandlers = { onEvent: value => events.push(value), onCheckpoint: message => statuses.push(message.runStatus),
    onError: error => errors.push(error.message), onDone() { completions++; done.resolve(); } };
  return { events, statuses, errors, handlers, done: done.promise, completions: () => completions };
}
function fixture({ kind, terminal = 'ended', mode = 'model', heldCancellation }: { kind: 'memory' | 'http'; mode?: 'model' | 'cli'; terminal?: 'ended' | 'cancelled' | 'error'; heldCancellation?: Promise<void> }) {
  const host = testRuntime(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let starts = 0, cancellations = 0; const cursors: number[] = [], prompts: string[] = [];
  const receipt = { runId: 'run', mode, status: 'pending' as const, expiresAt: 301000, conversationId: 'chat' };
  const status = { ended: 'completed', cancelled: 'cancelled', error: 'interrupted' }[terminal];
  const usage = { kind: 'usage' as const, durationMs: 8000, costUsdMicros: '70000', totalCostUsdMicros: '580000', complete: false, costBasis: 'estimated' as const };
  async function pause({ signal }: { signal?: AbortSignal }) {
    entered.resolve();
    if (signal?.aborted) return;
    const aborted = Promise.withResolvers<void>(); const abort = () => aborted.resolve();
    signal?.addEventListener('abort', abort, { once: true });
    await Promise.race([release.promise, aborted.promise]); signal?.removeEventListener('abort', abort);
  }
  const api = kind === 'http' ? createHttpStudioApi({ baseUrl: 'http://127.0.0.1:31000', observer: { observe() {} },
    runtime: { ...host.runtime, timers: { ...host.runtime.timers, async wait() {} } },
    async fetch(url, options) {
      const path = new URL(String(url));
      if (path.pathname === '/api/runs') { starts++; prompts.push(JSON.parse(String(options?.body)).prompt); return Response.json({ ok: true, value: receipt }); }
      if (path.pathname === '/api/tools/call') {
        expect(JSON.parse(String(options?.body))).toMatchObject({ name: 'om_runs_cancel', input: { runId: 'run' } });
        cancellations++;
        await heldCancellation;
        return Response.json({ ok: true, value: { status: 'completed', output: { runId: 'run', status: 'cancelled' } } });
      }
      const after = Number(path.searchParams.get('after')); cursors.push(after);
      if (after === 0) return Response.json({ ok: true, value: { runId: 'run', status: 'running', events: [event({ sequence: 1 })] } });
      await pause({ signal: options?.signal ?? undefined });
      return Response.json({ ok: true, value: { runId: 'run', status, events: [event({ sequence: 2, kind: terminal })], usage } });
    } }) : {
    ...createSampleStudioApi({ runtime: host.runtime }),
    async start(input: { message: { text: string } }) { starts++; prompts.push(input.message.text); return { ok: true as const, value: receipt }; },
    async *events(input: { after: number; signal: AbortSignal }) {
      cursors.push(input.after);
      if (input.after === 0) { yield { ok: true as const, value: event({ sequence: 1 }) }; yield { ok: true as const, value: event({ sequence: 1 }) }; }
      await pause({ signal: input.signal });
      if (!input.signal.aborted) yield { ok: true as const, value: event({ sequence: 2, kind: terminal }) };
    },
    async runStatus() { return { ok: true as const, value: { runId: 'run', status: status as 'completed' | 'cancelled' | 'interrupted', usage } }; },
    async cancel() { cancellations++; await heldCancellation; return { ok: true as const, value: { runId: 'run', status: 'cancelled' as const } }; },
  };
  const session = createChatSession({ api, runtime: host.runtime, frontendSessionId: () => 'frontend', async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
  const input = { history: [{ id: 'user', role: 'user' as const, content: 'hello' }], signal: new AbortController().signal };
  return { host, api, session, input, entered: entered.promise, release: () => release.resolve(), starts: () => starts, cancellations: () => cancellations, cursors, prompts };
}

describe.each([{ kind: 'memory', mode: 'model' }, { kind: 'http', mode: 'model' }, { kind: 'memory', mode: 'cli' }, { kind: 'http', mode: 'cli' }] as const)('$kind $mode session-backed Jini transport', ({ kind, mode }) => {
  it('returns acceptance before completion and retains reported usage with explicit estimate provenance', async () => {
    const f = fixture({ kind, mode }), r = recorder();
    try {
      expect(await f.session.transport.startRun(f.input, r.handlers)).toEqual({ runId: 'run' }); await f.entered;
      expect(r.completions()).toBe(0); expect(await f.session.transport.fetchRunStatus('run')).toBe('running');
      expect(r.events).toEqual([{ kind: 'text', text: 'Hello' }]);
      f.release(); await r.done;
      expect(r.completions()).toBe(1); expect(r.statuses.at(-1)).toBe('succeeded'); expect(r.errors).toEqual([]);
      expect(r.events).toContainEqual({ kind: 'usage', durationMs: 8000, inputTokens: undefined, outputTokens: undefined, costUsd: .07 });
      expect(r.events).toContainEqual({ kind: 'ext', name: 'om.usage-evidence', data: { costBasis: 'estimated', complete: false, totalCostUsdMicros: '580000' } });
      expect(f.starts()).toBe(1); await vi.waitFor(() => expect(f.host.pending()).toBe(0));
    } finally { f.release(); f.session.dispose(); }
  });
  it('detaches without cancelling, then reattaches from the cursor without another start', async () => {
    const f = fixture({ kind, mode }), first = recorder(), next = recorder(), controller = new AbortController();
    try {
      await f.session.transport.startRun({ ...f.input, signal: controller.signal }, first.handlers); await f.entered;
      controller.abort(); expect(f.cancellations()).toBe(0); await vi.waitFor(() => expect(f.host.pending()).toBe(0));
      await f.session.transport.reattachRun('run', next.handlers, { signal: new AbortController().signal });
      f.release(); await next.done;
      expect(f.starts()).toBe(1); expect(first.completions()).toBe(0); expect(next.completions()).toBe(1);
      expect(next.events.filter(item => item.kind === 'text')).toEqual([]); expect(next.statuses).toEqual(['running', 'succeeded']);
      expect(f.cursors).toContain(1);
    } finally { f.release(); f.session.dispose(); }
  });
  it('reattaches an existing server run without ever calling start', async () => {
    const f = fixture({ kind, mode }), r = recorder();
    try {
      await f.session.transport.reattachRun('run', r.handlers, { signal: f.input.signal });
      await f.entered; f.release(); await r.done;
      expect(f.starts()).toBe(0); expect(r.events).toContainEqual({ kind: 'text', text: 'Hello' });
      expect(r.completions()).toBe(1); expect(r.statuses.at(-1)).toBe('succeeded');
    } finally { f.release(); f.session.dispose(); }
  });
  it('Stop requests cancellation and emits one canceled terminal callback', async () => {
    const receipt = Promise.withResolvers<void>();
    const f = fixture({ kind, mode, heldCancellation: receipt.promise }), r = recorder();
    try {
      await f.session.transport.startRun(f.input, r.handlers); await f.entered;
      const stopped = f.session.transport.stopRun('run');
      await f.session.transport.stopRun('run');
      expect(f.cancellations()).toBe(1);
      expect(f.session.currentRun()?.runId).toBe('run');
      expect(r.completions()).toBe(0);
      receipt.resolve(); await stopped; await r.done;
      await vi.waitFor(() => expect(f.host.pending()).toBe(0));
      expect(f.cancellations()).toBe(1); expect(r.completions()).toBe(1); expect(r.statuses.at(-1)).toBe('canceled');
      expect(f.session.getSnapshot().status).toBe('cancelled');
    } finally { receipt.resolve(); f.release(); f.session.dispose(); }
  });
  it.each([['cancelled', 'canceled'], ['error', 'failed']] as const)('maps %s without claiming success', async (terminal, expected) => {
    const f = fixture({ kind, mode, terminal }), r = recorder();
    try {
      await f.session.transport.startRun(f.input, r.handlers); f.release(); await r.done;
      expect(r.statuses.at(-1)).toBe(expected); expect(r.completions()).toBe(1); expect(r.errors).toHaveLength(terminal === 'error' ? 1 : 0);
    } finally { f.release(); f.session.dispose(); }
  });
});

it('detaches expired observation and reads scoped status without submitting a cancellation', async () => {
  const f = fixture({ kind: 'http' }), r = recorder();
  try {
    await f.session.transport.startRun(f.input, r.handlers); await f.entered;
    f.host.advance({ ms: 300000 });
    await r.done;
    expect(f.session.getSnapshot().status).toBe('expired');
    expect(f.session.currentRun()).toBeNull();
    expect(f.cancellations()).toBe(0);
    expect(f.cursors.filter(cursor => cursor === 1)).toHaveLength(2);
  } finally { f.release(); f.session.dispose(); }
});
it('delivers distinct live deltas in page order with one observer notification per page', async () => {
  const host = testRuntime(); const r = recorder(); const size = 100; let notifications = 0, atFirst = -1, atLast = -1, seen = 0;
  const chunks = Array.from({ length: size }, (_, index) => 'Chunk ' + (index + 1) + '. ');
  const observedReplies: string[] = [];
  const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:31000', observer: { observe() {} }, runtime: { ...host.runtime, timers: { ...host.runtime.timers, async wait() {} } },
    async fetch(url) {
      const path = new URL(String(url));
      if (path.pathname === '/api/runs') return Response.json({ ok: true, value: { runId: 'run', mode: 'cli', status: 'pending', expiresAt: 301000 } });
      if (Number(path.searchParams.get('after')) === size) {
        return Response.json({ ok: true, value: { runId: 'run', status: 'completed', events: [event({ sequence: size + 1, kind: 'ended' })] } });
      }
      return Response.json({ ok: true, value: { runId: 'run', status: 'running', events: chunks.map((text, index) => event({ sequence: index + 1, text })) } });
    } });
  const session = createChatSession({ api, runtime: host.runtime, async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
  session.subscribe({ listener() {
    notifications++;
    const snapshot = session.getSnapshot();
    const reply = snapshot.messages.find(message => message.id === 'run-reply');
    if (snapshot.status === 'running' && reply?.text) observedReplies.push(reply.text);
  } });
  const handlers: RunHandlers = { ...r.handlers, onEvent(value) { r.handlers.onEvent(value); if (value.kind !== 'text') return; seen++; if (seen === 1) atFirst = notifications; if (seen === size) atLast = notifications; } };
  try {
    await session.transport.startRun({ history: [{ id: 'user', role: 'user', content: 'hello' }], signal: new AbortController().signal }, handlers); await r.done;
    expect(seen).toBe(size); expect(atLast).toBe(atFirst); expect(r.statuses.at(-1)).toBe('succeeded');
    expect(r.events.filter(value => value.kind === 'text').map(value => value.text)).toEqual(chunks);
    expect(observedReplies).toEqual([chunks.join('')]);
    expect(session.getSnapshot().messages.find(message => message.id === 'run-reply')?.text).toBe(chunks.join(''));
  } finally { session.dispose(); }
});
it.each([[new Error('Minified React error #185; reply text'), 'react_error_185 after event 1'], [new TypeError('reply text'), 'TypeError after event 1']])('a display failure reports a fixed code without reply text and keeps what arrived', async (failure, outcome) => {
  const host = testRuntime(), r = recorder(), observed: unknown[] = []; const checkpoints: unknown[] = [];
  const api = { ...createSampleStudioApi({ runtime: host.runtime }), async start() { return { ok: true as const, value: { runId: 'run', status: 'pending' as const, mode: 'cli' as const, expiresAt: 301000 } }; },
    async *events() { yield { ok: true as const, value: event({ sequence: 1 }) }; } };
  const session = createChatSession({ api, runtime: host.runtime, observer: { observe(value) { observed.push(value); } }, async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
  const handlers: RunHandlers = { ...r.handlers, onEvent() { throw failure; }, onCheckpoint(message) { checkpoints.push(message.events); r.handlers.onCheckpoint?.(message); } };
  try {
    await session.transport.startRun({ history: [{ id: 'user', role: 'user', content: 'hello' }], signal: new AbortController().signal }, handlers); await r.done;
    expect(session.getSnapshot().notice).toBe('Run stream interrupted. Saved work remains on the server.');
    expect(observed).toEqual([{ operation: 'studio.chat.stream_interrupted', outcome, correlationId: 'correlation', traceId: 'trace', runId: 'run' }]);
    expect(checkpoints.at(-1)).toEqual([{ kind: 'text', text: 'Hello' }]);
  } finally { session.dispose(); }
});
// Root: the session recovered from a rejected request and dropped the reason (bug 5852).
it('logs why a chat could not be switched', async () => {
  const host = testRuntime(), observed: unknown[] = [];
  const api = { ...createSampleStudioApi({ runtime: host.runtime }), async conversation(): Promise<never> { throw new TypeError('saved text'); } };
  const session = createChatSession({ api, runtime: host.runtime, observer: { observe(value) { observed.push(value); } }, async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
  try {
    await session.selectConversation({ conversationId: 'saved' });
    expect(observed).toContainEqual({ operation: 'studio.chat.switch', outcome: 'TypeError', correlationId: 'studio.chat.switch', traceId: 'studio.chat.switch' });
  } finally { session.dispose(); }
});
it('observing a reattached run does not expire it at the old five minute limit', async () => {
  const f = fixture({ kind: 'memory' }), r = recorder();
  try {
    await f.session.transport.reattachRun('run', r.handlers, { signal: f.input.signal }); await f.entered;
    f.host.advance({ ms: 300001 });
    expect(f.session.getSnapshot().status).toBe('running'); expect(f.cancellations()).toBe(0);
  } finally { f.release(); f.session.dispose(); }
});
it('status drains even a short byte-limited intermediate page of a completed run', async () => {
  const host = testRuntime(), cursors: number[] = [];
  const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:31000', runtime: host.runtime, observer: { observe() {} }, async fetch(url) {
    const after = Number(new URL(String(url)).searchParams.get('after')); cursors.push(after);
    return Response.json({ ok: true, value: { runId: 'run', status: after ? 'completed' : 'running', events: [after ? event({ sequence: 2, kind: 'ended' }) : event({ sequence: 1 })] } });
  } });
  expect(await api.runStatus!({ runId: 'run' })).toMatchObject({ ok: true, value: { runId: 'run', status: 'completed' } });
  expect(cursors).toEqual([0, 1]); expect(host.pending()).toBe(0);
});
it('status rejects foreign run identities rather than exposing another run', async () => {
  const host = testRuntime();
  const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:31000', runtime: host.runtime, observer: { observe() {} }, async fetch() {
    return Response.json({ ok: true, value: { runId: 'foreign', status: 'completed', events: [event({ sequence: 1, kind: 'ended' })] } });
  } });
  expect(await api.runStatus!({ runId: 'run' })).toMatchObject({ ok: false, error: { code: 'protocol_mismatch' } });
});
it('selected add-ons add instructions; removing them removes the instruction and grants no authority', async () => {
  for (const pluginInstructions of [['Fixture plugin (fixture)'], []]) {
    const f = fixture({ kind: 'memory' }), r = recorder();
    try {
      await f.session.transport.startRun({ ...f.input, context: { pluginInstructions } }, r.handlers); f.release(); await r.done;
      expect(f.prompts[0].includes('Fixture plugin')).toBe(pluginInstructions.length > 0);
      if (pluginInstructions.length) expect(f.prompts[0]).toContain('This selection grants no authority.');
    } finally { f.release(); f.session.dispose(); }
  }
});
it('rejects invalid image attachments before starting a run', async () => {
  const f = fixture({ kind: 'memory' });
  try {
    await expect(f.session.transport.startRun({ ...f.input, attachments: [{ path: 'image', name: 'image.png', kind: 'image' }] }, recorder().handlers)).rejects.toThrow('Invalid attachment.');
    expect(f.starts()).toBe(0);
  } finally { f.session.dispose(); }
});

it.each(['missing_executable', 'login_required', 'unsupported_policy', 'unsupported_model', 'bridge_failed', 'timeout', 'cli_failed'] as const)('renders a sanitized CLI %s failure through the same transport', async category => {
 const host = testRuntime(); const base = createSampleStudioApi({ runtime: host.runtime });
 const api = { ...base, async start() { return { ok: true as const, value: { runId: 'run', status: 'pending' as const, mode: 'cli' as const, expiresAt: 301000 } }; },
  async *events() { yield { ok: true as const, value: { ...event({ sequence: 1, kind: 'error' }), payload: { code: 'unavailable', category } } }; },
  async runStatus() { return { ok: true as const, value: { runId: 'run', status: 'interrupted' as const } }; },
 };
 const session = createChatSession({ api, runtime: host.runtime, async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
 const r = recorder();
 try {
  await session.transport.startRun({ history: [{ id: 'user', role: 'user', content: 'offline request' }], signal: new AbortController().signal }, r.handlers);
  await r.done; expect(session.getSnapshot().mode).toBe('cli'); expect(session.getSnapshot().status).toBe('unavailable');
  expect(r.errors[0]).not.toContain('Unsafe or invalid event'); expect(r.errors[0]).not.toContain('private stderr');
  if (category === 'bridge_failed') expect(r.errors[0]).toContain('Inference was not started');
  if (category === 'login_required') expect(r.errors[0]).toContain('terminal');
 } finally { session.dispose(); }
});

it.each([false, true])('validates live plugin snapshots and checkpoints for a foreign conversation=%s', async foreign => {
  const f = fixture({ kind: 'memory' }), r = recorder();
  const checkpoints: (readonly AgentEvent[] | undefined)[] = [];
  const preference = { decision: null, excluded: [] };
  const plugins = [{ id: 'guide', name: 'Guide' }];
  const snapshot = { type: 'agent_plugins', conversationId: 'chat', state: preference, plugins };
  const empty: RunEvent = { ...event({ sequence: 1, kind: 'agent_plugins' }), payload: { ...snapshot, plugins: [] } };
  const usage: RunEvent = { ...event({ sequence: 2, kind: 'agent_plugins' }), payload: { ...snapshot, conversationId: foreign ? 'other' : 'chat' } };
  f.api.events = async function* () {
    for (const value of [empty, usage, usage, event({ sequence: 3, kind: 'ended' })]) yield { ok: true as const, value };
  };
  try {
    await f.session.transport.startRun(f.input, { ...r.handlers, onCheckpoint: message => checkpoints.push(message.events) });
    await r.done;
    const clear = { kind: 'ext', name: 'agent_plugins', data: { conversationId: 'chat', state: preference, plugins: [] } };
    const used = { kind: 'ext', name: 'agent_plugins', data: { conversationId: 'chat', state: preference, plugins } };
    const snapshots = r.events.filter(item => item.kind === 'ext' && item.name === 'agent_plugins');
    expect(snapshots).toEqual(foreign ? [clear] : [clear, used]);
    expect(checkpoints.at(-1)).toEqual(expect.arrayContaining(snapshots));
    expect(r.errors).toHaveLength(foreign ? 1 : 0);
  } finally { f.session.dispose(); }
});

it('serializes the bounded exclusions and background screen context in the ordinary HTTP run request', async () => {
  const host = testRuntime(), bodies: unknown[] = [];
  const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:31000', observer: { observe() {} }, runtime: host.runtime,
    async fetch(_url, options) {
      bodies.push(JSON.parse(String(options?.body)));
      return Response.json({ ok: true, value: { runId: 'run', status: 'pending', conversationId: 'chat', expiresAt: 301000 } });
    },
  });
  const start = { message: { id: 'user', role: 'user' as const, text: 'Hello' }, signal: new AbortController().signal, conversationId: 'chat' };
  const screen = { page: 'media-library', activeTab: 'library', tab: 'library', selection: { kind: 'lightbox', id: 'asset-1' } } as const;
  expect(await api.start({ ...start, excludedAgentPluginIds: ['guide'], watch: false, screen })).toMatchObject({ ok: true });
  expect(bodies).toEqual([{ prompt: 'Hello', conversationId: 'chat', excludedAgentPluginIds: ['guide'], watch: false, screen }]);
  expect(await api.start({ ...start, excludedAgentPluginIds: Array(101).fill('guide') })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(bodies).toHaveLength(1);
});
