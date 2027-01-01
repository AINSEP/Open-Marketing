import { describe, it, expect, vi } from "vitest";
import { chatImageMaxBytes, chatMaxImages } from "@open-marketing/contracts";
import type { AssistantSettingsStatus, RunEvent, NavigationResult } from "@open-marketing/contracts";
import { createChatSession, redactChatText } from "../src/features/chat-run/index.js";
import { createHttpStudioApi, createSampleStudioApi } from "../src/shared/api/index.js";
import type { StudioApiPort } from "../src/shared/api/index.js";
import { testRuntime } from "./support/runtime.js";

function event(required: { sequence: number; kind?: RunEvent["kind"]; payload?: RunEvent["payload"] }): RunEvent {
  return { protocolVersion: 1, eventId: "event-" + required.sequence, runId: "run-1", sequence: required.sequence, correlationId: "correlation-1", traceId: "trace-1", kind: required.kind ?? "delta", payload: required.payload ?? { type: "message", message: { id: "assistant-1", role: "assistant", text: "Fixture response" } } };
}
function setup(required: { override?: Partial<StudioApiPort>; frontend?: { frontendSessionId(): string; frontendBindToken(): string; reattachFrontend(): Promise<{ sessionId: string; bindToken: string }> } } = {}) {
  const host = testRuntime(); const acknowledgements: NavigationResult[] = [];
  const api: StudioApiPort = { ...createSampleStudioApi({ runtime: host.runtime }), async start() { return { ok: true, value: { runId: "run-1", status: "pending", expiresAt: 11000 } }; }, async cancel(input) { return { ok: true, value: { runId: input.runId, status: "cancelled" } }; }, async *events() { yield { ok: true, value: event({ sequence: 1 }) }; yield { ok: true, value: event({ sequence: 1 }) }; yield { ok: true, value: event({ sequence: 2, kind: "ended", payload: { type: "status", text: "done" } }) }; }, async acknowledgeNavigation(input) { acknowledgements.push(input.result); return { ok: true, value: { status: "recorded" } }; }, ...required.override };
  const session = createChatSession({ api, runtime: host.runtime, ...required.frontend, async navigate(input) { return { status: "failed", actionId: input.action.actionId, error: { code: "unavailable", message: "No browser", retryable: false } }; } });
  return { host, session, acknowledgements };
}

it.each(['creating the fork', 'refreshing history'] as const)('keeps the newer chat selection while %s', async phase => {
  const fork = { conversationId: 'fork', title: 'Split chat', createdAt: 1000, updatedAt: 1000 };
  const receipt = { ok: true, value: fork } as const;
  const release = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const read = vi.fn<NonNullable<StudioApiPort['conversation']>>(async ({ conversationId }) => ({ ok: true,
    value: { conversation: { ...fork, conversationId }, messages: [{ id: 'saved', role: 'assistant', text: conversationId }], cursor: null } }));
  const { session } = setup({ override: {
    conversation: read,
    async forkConversation() {
      if (phase === 'creating the fork') { waiting.resolve(); await release.promise; }
      return receipt;
    },
    async conversations() {
      if (phase === 'refreshing history') { waiting.resolve(); await release.promise; }
      return { ok: true, value: { items: [fork], cursor: null } };
    },
  } });
  try {
    await session.selectConversation({ conversationId: 'original' });
    const splitting = session.forkConversation({ title: fork.title, summary: 'First reply' });
    await waiting.promise;
    await session.selectConversation({ conversationId: 'chosen' });
    release.resolve();
    await splitting;
    expect(session.getSnapshot()).toMatchObject({ conversationId: 'chosen', messages: [{ id: 'saved', role: 'assistant', text: 'chosen' }] });
    expect(session.getSnapshot().conversations).toContainEqual(fork);
    expect(read.mock.calls.map(([input]) => input.conversationId)).toEqual(['original', 'chosen']);
  } finally { release.resolve(); session.dispose(); }
});

it('creates one saved chat when Split is pressed twice before the fork opens', async () => {
  const fork = { conversationId: 'fork', title: 'Split chat', createdAt: 1000, updatedAt: 1000 };
  const receipt = { ok: true, value: fork } as const;
  const release = Promise.withResolvers<void>();
  const opening = Promise.withResolvers<void>();
  const create = vi.fn<NonNullable<StudioApiPort['forkConversation']>>(async () => receipt);
  const { session } = setup({ override: {
    forkConversation: create,
    async conversation({ conversationId }) {
      if (conversationId === fork.conversationId) { opening.resolve(); await release.promise; }
      return { ok: true, value: { conversation: { ...fork, conversationId }, messages: [], cursor: null } };
    },
  } });
  try {
    await session.selectConversation({ conversationId: 'original' });
    const input = { title: fork.title, summary: 'First reply' };
    const first = session.forkConversation(input);
    await opening.promise;
    const second = session.forkConversation(input);
    release.resolve();
    await Promise.all([first, second]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().conversationId).toBe(fork.conversationId);
    await session.forkConversation(input);
    expect(create).toHaveBeenCalledTimes(2);
  } finally { release.resolve(); session.dispose(); }
});
it("masks a wrapped Base64 token without masking a readable campaign ID", () => {
  const token = "/9aZQ2mX7+pL4vB8nR1tY6wC3hJ5dF0gS2eU7iO4k/8=";
  const campaign = "campaign-40d6a98b-918c-4a31-b157-ead6774a9eb9";
  const result = redactChatText({ text: `Review ${campaign}, not "${token}".` });
  expect(result).toMatchObject({ text: `Review ${campaign}, not "[token removed]".`, secretRedacted: true });
});

it("full-message replay is deduplicated and completion is driven by a terminal event", async () => {
  const { session, host } = setup(); await session.send({ text: "a brief" });
  expect(session.getSnapshot().status).toBe("complete");
  expect(session.getSnapshot().messages.filter(message => message.id === "assistant-1")).toEqual([{ id: "assistant-1", role: "assistant", text: "Fixture response" }]);
  expect(host.pending()).toBe(0); session.dispose();
});
it("an event stream ending early does not masquerade as a completed response", async () => {
  const { session } = setup({ override: { async *events() { yield { ok: true, value: event({ sequence: 1 }) }; } } });
  await session.send({ text: "a brief" }); expect(session.getSnapshot().status).toBe("unavailable");
  expect(session.getSnapshot().notice).toBe("Stream ended without a completion event. Outcomes are unconfirmed."); session.dispose();
});
it("drops one run's failure reason when another run is reattached", async () => {
  const { session } = setup({ override: { async *events() { yield { ok: true, value: event({ sequence: 1, kind: "error", payload: { code: "unavailable", category: "RATE_LIMITED" } }) }; } } });
  await session.send({ text: "a brief" });
  expect(session.getSnapshot().turnOutcome).toEqual({ kind: "failed", service: "RATE_LIMITED" });
  await session.transport.reattachRun("run-2", { onEvent() {}, onDone() {}, onError() {} } as never);
  expect(session.getSnapshot().turnOutcome?.service).toBeUndefined();
  session.dispose();
});
it("records an empty completed turn so the dock can explain it", async () => {
  const { session } = setup({ override: { async *events() { yield { ok: true, value: event({ sequence: 1, kind: "ended", payload: { type: "status", text: "done" } }) }; } } });
  await session.send({ text: "a brief" });
  expect(session.getSnapshot()).toMatchObject({ status: "complete", turnOutcome: { kind: "empty" } });
  session.dispose();
});
it("does not flag a turn that delivered assistant text", async () => {
  const { session } = setup(); await session.send({ text: "a brief" });
  expect(session.getSnapshot().turnOutcome).toBeUndefined(); session.dispose();
});
it("records a runtime error as a failed turn", async () => {
  const { session } = setup({ override: { async *events() { yield { ok: true, value: event({ sequence: 1, kind: "error", payload: { code: "unavailable", category: "cli_failed" } }) }; } } });
  await session.send({ text: "a brief" });
  expect(session.getSnapshot()).toMatchObject({ status: "unavailable", turnOutcome: { kind: "failed" } });
  session.dispose();
});
it("clears the failed-turn recovery after the owner switches runtime", async () => {
  const settings = { ready: true, status: "ready" as const, settings: { mode: "cli" as const, runtimeId: "first", provider: "first", model: "standard", connectionId: null },
    runtimes: [
      { id: "cli:first", runtimeId: "first", provider: "first", name: "First CLI", mode: "cli" as const, available: true, authStatus: "ok" as const, models: [{ id: "standard", label: "Standard", reasoning: [] }], reasoningOptions: [] },
      { id: "second", name: "Second API", mode: "model" as const, available: true, authStatus: "ok" as const, models: [{ id: "remote", label: "Remote", reasoning: [] }], reasoningOptions: [] },
    ] };
  const { session } = setup({ override: {
    async settings() { return { ok: true, value: settings }; },
    async setSettings(input) { return { ok: true, value: { ...settings, settings: input.settings } }; },
    async *events() { yield { ok: true, value: event({ sequence: 1, kind: "error", payload: { code: "unavailable", category: "cli_failed" } }) }; },
  } });
  await session.refresh(); await session.send({ text: "a brief" });
  expect(session.getSnapshot().turnOutcome).toEqual({ kind: "failed" });
  expect(await session.selectRuntime({ provider: "second", model: "remote" })).toBe(true);
  expect(session.getSnapshot().turnOutcome).toBeUndefined(); session.dispose();
});
it("navigation failures are acknowledged as failures rather than requested-as-completed", async () => {
  const action = { kind: "navigate", actionId: "nav-1", target: "campaigns" };
  const { session, acknowledgements } = setup({ override: { async *events() { yield { ok: true, value: event({ sequence: 1, payload: { type: "navigation", action } }) }; yield { ok: true, value: event({ sequence: 2, kind: "ended", payload: { type: "status", text: "done" } }) }; } } });
  await session.send({ text: "open campaigns" });
  expect(acknowledgements).toEqual([{ status: "failed", actionId: "nav-1", error: { code: "unavailable", message: "No browser", retryable: false } }]);
  expect(session.getSnapshot().navigation).toEqual(acknowledgements[0]); session.dispose();
});
it("keeps observing a requested cancellation until a terminal event", async () => {
  const terminal = Promise.withResolvers<void>();
  const { session } = setup({ override: { async *events() { await terminal.promise; yield { ok: true, value: event({ sequence: 1, kind: 'cancelled', payload: {} }) }; },
    async cancel(input) { return { ok: true, value: { runId: input.runId, status: "requested" } }; } } });
  const sending = session.send({ text: "a brief" }); await vi.waitFor(() => expect(session.getSnapshot().status).toBe("running"));
  await session.cancel();
  expect(session.getSnapshot()).toMatchObject({ status: 'running', cancellationNotice: 'Cancellation requested; remote completion is unconfirmed.' });
  terminal.resolve(); await sending;
  expect(session.getSnapshot().status).toBe('cancelled'); session.dispose();
});
it("expiry aborts observation without dispatching a cancellation", async () => {
  const fixture = testRuntime(); const cancelled: string[] = [];
  const { session, host } = setup({ override: { async *events(input) { await fixture.runtime.timers.wait({ delayMs: 60000, signal: input.signal }); }, async cancel(input) { cancelled.push(input.reason); return { ok: true, value: { runId: input.runId, status: "cancelled" } }; } } });
  const sending = session.send({ text: "a brief" }); await vi.waitFor(() => expect(session.getSnapshot().status).toBe("running")); host.advance({ ms: 10000 }); await sending;
  expect(session.getSnapshot().status).toBe("expired"); expect(cancelled).toEqual([]);
  expect(session.getSnapshot().notice).toBe("Run expired. External outcomes remain unconfirmed."); session.dispose();
});
it("invalid and sensitive events cannot enter the transcript", async () => {
  const { session } = setup({ override: { async *events() { yield { ok: true, value: event({ sequence: 1, payload: { type: "message", message: { id: "unsafe", role: "assistant", text: "Bearer confidential-value" } } }) }; } } });
  await session.send({ text: "a brief" }); expect(session.getSnapshot().status).toBe("unavailable");
  expect(session.getSnapshot().messages.some(message => message.id === "unsafe")).toBe(false); session.dispose();
});
it("cancelling an unresolved start clears its timer and rejects its late receipt", async () => {
  const deferred = Promise.withResolvers<Awaited<ReturnType<StudioApiPort["start"]>>>();
  const { session, host } = setup({ override: { start() { return deferred.promise; } } });
  const pending = session.send({ text: "a brief" }); await Promise.resolve();
  await session.cancel(); expect(host.pending()).toBe(0); expect(session.getSnapshot().status).toBe("cancelled");
  host.advance({ ms: 15000 }); expect(session.getSnapshot().status).toBe("cancelled");
  deferred.resolve({ ok: true, value: { runId: "late-run", status: "pending", expiresAt: 999999 } }); await pending;
  expect(session.getSnapshot().status).toBe("cancelled"); session.dispose();
});
it("recognizable credentials are rejected before outgoing transcript insertion", async () => {
  const { session } = setup(); await session.send({ text: "Bearer credential-value" });
  expect(session.getSnapshot().messages).toEqual([]); expect(session.getSnapshot().notice).toBe("Message rejected: keep credentials out of chat."); session.dispose();
});
it("a repeated stop cannot convert pending server cancellation into local success", async () => {
  const fixture = testRuntime(); let count = 0;
  const { session } = setup({ override: { async *events(input) { await fixture.runtime.timers.wait({ delayMs: 60000, signal: input.signal }); }, async cancel(input) { count += 1; return { ok: true, value: { runId: input.runId, status: "requested" } }; } } });
  const sending = session.send({ text: "a brief" }); await vi.waitFor(() => expect(session.getSnapshot().status).toBe("running"));
  await session.cancel(); await session.cancel();
  expect(count).toBe(1); expect(session.getSnapshot().status).toBe("running");
  expect(session.getSnapshot().cancellationNotice).toBe("Cancellation requested; remote completion is unconfirmed."); session.dispose(); await sending;
});

it('forwards validated image references through the Jini session transport', async () => {
  const start = vi.fn<StudioApiPort['start']>(async () => ({ ok: true, value: { runId: 'run-1', status: 'pending', expiresAt: 11000 } }));
  const { session } = setup({ override: { start } });
  const ref = { path: 'asset', name: 'image.png', kind: 'image' as const, size: 20 };
  try {
    await session.transport.startRun({ history: [{ id: 'question', role: 'user', content: 'Look at this' }], attachments: [ref], signal: new AbortController().signal }, { onEvent() {}, onError() {}, onDone() {} });
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0][0]).toMatchObject({ message: { text: 'Look at this' }, attachments: [ref] });
  } finally { session.dispose(); }
});
it('invalid image refs and partial-invalid batches fail before a send or local transcript insertion', async () => {
  const start = vi.fn<StudioApiPort['start']>(async () => ({ ok: false, error: { code: 'conflict', message: 'Unexpected run', retryable: false } }));
  const { session } = setup({ override: { start } });
  const ref = { path: 'asset', name: 'image.png', kind: 'image' as const, size: 20 };
  try {
    for (const attachments of [[{ ...ref, name: 'bad/filename' }], [{ ...ref, size: chatImageMaxBytes + 1 }], [ref, { ...ref, path: '' }]]) {
      await expect(session.transport.startRun({ history: [{ id: 'question', role: 'user', content: 'Look' }], attachments, signal: new AbortController().signal }, { onEvent() {}, onError() {}, onDone() {} })).rejects.toThrow('Invalid attachment.');
    }
    await expect(session.transport.startRun({ history: [{ id: 'question', role: 'user', content: 'Look' }], attachments: Array(chatMaxImages + 1).fill(ref), signal: new AbortController().signal }, { onEvent() {}, onError() {}, onDone() {} }))
      .rejects.toThrow('Send at most 100 images per turn.');
    expect(start).not.toHaveBeenCalled(); expect(session.getSnapshot().messages).toEqual([]);
  } finally { session.dispose(); }
});

it('uploads raw image bytes, validates server refs and includes them in the HTTP run request', async () => {
  const host = testRuntime(); const observed: unknown[] = [];
  const ref = { path: 'asset', name: 'private image.png', kind: 'image' as const, size: 4 };
  const calls: { url: string; body: unknown; contentType: string | null }[] = [];
  let invalidReply = false;
  const api = createHttpStudioApi({ baseUrl: 'http://localhost', runtime: host.runtime, observer: { observe(event) { observed.push(event); } },
    async fetch(url, options) {
      calls.push({ url: String(url), body: options?.body, contentType: new Headers(options?.headers).get('content-type') });
      if (String(url).includes('/api/attachments')) return Response.json({ ok: true, value: invalidReply ? { ...ref, kind: 'file' } : ref });
      return Response.json({ ok: true, value: { runId: 'run-1', status: 'pending', expiresAt: 11000 } });
    } });
  const file = new File(['data'], ref.name, { type: 'image/png' });
  const signal = new AbortController().signal;
  expect(await api.attachments!.upload({ file, signal })).toEqual({ ok: true, value: ref });
  expect(calls[0]).toEqual({ url: 'http://localhost/api/attachments?name=private%20image.png', body: file, contentType: 'application/octet-stream' });
  await api.start({ message: { id: 'question', role: 'user', text: 'Look' }, attachments: [ref], signal });
  expect(JSON.parse(String(calls[1].body))).toEqual({ prompt: 'Look', attachments: [ref] });
  expect(calls[1].contentType).toBe('application/json');
  invalidReply = true;
  expect((await api.attachments!.upload({ file, signal })).ok).toBe(false);
  const controller = new AbortController(); controller.abort();
  expect(await api.attachments!.upload({ file, signal: controller.signal })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  expect(calls).toHaveLength(3);
  expect(JSON.stringify(observed)).not.toContain(ref.name);
  expect(host.pending()).toBe(0);
});

it('sends only the sanitized continuation to a run and emits no pasted token in any event', async () => {
  const token = 'fixture' + 'A'.repeat(60), starts: unknown[] = [], events: unknown[] = [];
  const tokenPaste = vi.fn<NonNullable<StudioApiPort['tokenPaste']>>(async () => ({ ok: true, value: { status: 'saved', pluginId: 'fixture', title: 'Fixture', target: 'fixture-token', text: 'Check this' } }));
  const { session } = setup({ override: { tokenPaste, async start(input) { starts.push(input.message); return { ok: true, value: { runId: 'run-1', status: 'pending', expiresAt: 11000 } }; } } });
  try {
    await session.transport.startRun({ history: [{ id: 'paste', role: 'user', content: token + ' Check this' }], signal: new AbortController().signal },
      { onEvent(event) { events.push(event); }, onError() {}, onDone(done) { events.push(done); } });
    await vi.waitFor(() => expect(session.getSnapshot().status).toBe('complete'));
    expect(tokenPaste).toHaveBeenCalledWith({ request: { text: token + ' Check this' } });
    expect(starts).toMatchObject([{ text: 'My Fixture token was just saved through the secure path, so do not ask for it again. Verify it with a read and tell me what you find. I also wrote: Check this' }]);
    expect(JSON.stringify([starts, events, session.getSnapshot()])).not.toContain(token);
  } finally { session.dispose(); }
});
it.each(['ambiguous', 'failed', 'throw'] as const)('never dispatches or inserts a token after %s', async status => {
  const start = vi.fn<StudioApiPort['start']>(), token = 'fixture' + 'A'.repeat(60);
  const { session } = setup({ override: { start, async tokenPaste() {
    if (status === 'throw') throw new Error(token);
    if (status === 'failed') return { ok: false, error: { code: 'unavailable', message: token, retryable: false } };
    return { ok: true, value: { status: 'ambiguous' } };
  } } });
  try { await session.send({ text: token }); expect(start).not.toHaveBeenCalled(); expect(session.getSnapshot().messages).toEqual([]); expect(JSON.stringify(session.getSnapshot())).not.toContain(token); }
  finally { session.dispose(); }
});
describe('messages the token check did not recognise', () => {
  const noMatch = { async tokenPaste() { return { ok: true as const, value: { status: 'no-match' as const } }; } };
  const hex = '0123456789abcdef'.repeat(2) + '01234567', mixed = 'aB3xQ9mZ'.repeat(6);
  it.each([
    ['bare mixed token', mixed], ['token with words', 'please use ' + mixed + ' for this'], ['bare hex token', hex],
    ['dotted token', mixed.slice(0, 18) + '.' + mixed.slice(0, 18) + '.' + mixed.slice(0, 18)],
    ['token split by a line break', mixed.slice(0, 24) + '\n' + mixed.slice(24)],
  ])('refuses a %s with a visible message and nothing sent', async (_name, text) => {
    const start = vi.fn<StudioApiPort['start']>();
    const { session } = setup({ override: { ...noMatch, start } });
    try {
      await session.send({ text });
      expect(start).not.toHaveBeenCalled(); expect(session.getSnapshot().messages).toEqual([]);
      expect(session.getSnapshot().secureRefused).toBe(true);
      expect(session.getSnapshot().secureNotice).toContain('so it was not sent');
      expect(JSON.stringify(session.getSnapshot())).not.toContain(mixed.slice(0, 18));
    } finally { session.dispose(); }
  });
  it.each([
    ['prefixed id', 'Open neutral-campaign-' + hex + ' please'], ['id ending a sentence', 'Look at neutral-campaign-' + hex + '.'],
    ['url', 'See https://example.com/a/' + mixed], ['slug', 'spring-sale-2026-facebook-retargeting-audience-v2-final'],
  ])('sends a %s unchanged', async (_name, text) => {
    const start = vi.fn<StudioApiPort['start']>(async () => ({ ok: true, value: { runId: 'run-1', status: 'pending', expiresAt: 11000 } }));
    const { session } = setup({ override: { ...noMatch, start } });
    try {
      await session.send({ text });
      expect(start.mock.calls[0][0].message.text).toBe(text);
      expect(session.getSnapshot().secureRefused).toBeFalsy();
    } finally { session.dispose(); }
  });
  it('clears a refusal when the next message goes out', async () => {
    const start = vi.fn<StudioApiPort['start']>(async () => ({ ok: true, value: { runId: 'run-1', status: 'pending', expiresAt: 11000 } }));
    const { session } = setup({ override: { ...noMatch, start } });
    try {
      await session.send({ text: hex }); expect(session.getSnapshot().secureRefused).toBe(true);
      await session.send({ text: 'A short question' });
      expect(session.getSnapshot().secureRefused).toBeFalsy(); expect(session.getSnapshot().secureNotice).toBeUndefined();
      expect(start).toHaveBeenCalledTimes(1);
    } finally { session.dispose(); }
  });
});
it('no-match preserves the existing credential refusal and empty remainder requests verification', async () => {
  const start = vi.fn<StudioApiPort['start']>(async () => ({ ok: true, value: { runId: 'run-1', status: 'pending', expiresAt: 11000 } }));
  const { session } = setup({ override: { start, async tokenPaste(input) { return { ok: true, value: input.request.text.startsWith('Bearer') ? { status: 'no-match' } : { status: 'saved', pluginId: 'fixture', title: 'Fixture', target: 'fixture-token', text: '' } }; } } });
  try {
    await session.send({ text: 'Bearer ' + 'x'.repeat(60) }); expect(start).not.toHaveBeenCalled();
    await session.send({ text: 'fixture' + 'A'.repeat(60) });
    expect(start.mock.calls[0][0].message.text).toBe('My Fixture token was just saved through the secure path, so do not ask for it again. Verify it with a read and tell me what you find.');
  } finally { session.dispose(); }
});

it('HTTP token ingress uses only a POST body and keeps it out of every run request and observer event', async () => {
  const host = testRuntime(), token = 'fixture' + 'A'.repeat(60), calls: { url: string; body: unknown }[] = [], events: unknown[] = [];
  const api = createHttpStudioApi({ baseUrl: 'http://localhost', runtime: host.runtime, observer: { observe(event) { events.push(event); } }, async fetch(url, init) {
    calls.push({ url: String(url), body: init?.body });
    if (String(url).endsWith('/token-paste')) return Response.json({ ok: true, value: { status: 'saved', pluginId: 'fixture', title: 'Fixture', target: 'fixture-token', text: 'Verify now' } });
    if (String(url).includes('/events')) return Response.json({ ok: true, value: { runId: 'run-1', status: 'completed', events: [] } });
    return Response.json({ ok: true, value: { runId: 'run-1', status: 'pending', expiresAt: 11000 } });
  } });
  const { session } = setup({ override: api });
  try {
    await session.transport.startRun({ history: [{ id: 'paste', role: 'user', content: token }], signal: new AbortController().signal }, { onEvent(event) { events.push(event); }, onError() {}, onDone(done) { events.push(done); } });
    await vi.waitFor(() => expect(calls.some(call => call.url.endsWith('/api/runs'))).toBe(true));
    expect(calls[0].url).toBe('http://localhost/api/addons/v1/integrations/token-paste');
    expect(JSON.stringify(calls.filter(call => !call.url.endsWith('/token-paste')))).not.toContain(token);
    expect(JSON.stringify([events, calls.map(call => call.url), session.getSnapshot()])).not.toContain(token);
  } finally { session.dispose(); }
});

function cliDiscovery(required: { pending: boolean }): AssistantSettingsStatus {
  return { settings: { mode: 'cli', runtimeId: 'cli', provider: 'fixture', model: 'fixture-model', connectionId: null },
    ready: !required.pending, status: required.pending ? 'unavailable' : 'ready',
    runtimes: [{ id: 'cli', runtimeId: 'cli', provider: 'fixture', name: 'CLI', mode: 'cli', available: !required.pending,
      models: [], reasoningOptions: [], installed: true, authStatus: 'ok', modelsSource: 'live', discoveryPending: required.pending }] };
}

it('waits for discovery before issuing exactly one run request', async () => {
  let pending = true;
  const start = vi.fn(async () => ({ ok: false as const, error: { code: 'conflict' as const, message: 'Fixture', retryable: false } }));
  const fixture = setup({ override: { start, settings: async () => ({ ok: true, value: cliDiscovery({ pending }) }) } });
  await fixture.session.refresh();
  const sending = fixture.session.send({ text: 'Keep this draft' });
  await vi.waitFor(() => expect(fixture.session.getSnapshot().notice).toContain('will send when ready'));
  expect(start).not.toHaveBeenCalled(); pending = false;
  fixture.host.advance({ ms: 1000 }); await sending;
  expect(start).toHaveBeenCalledTimes(1); fixture.session.dispose();
});

it('times out discovery without posting or inserting the draft and honors disposal', async () => {
 const start = vi.fn();
 const config = cliDiscovery({ pending: true });
 const f = setup({ override: { start, settings: async () => ({ ok: true, value: config }) } });
 await f.session.refresh();
 const sending = f.session.send({ text: 'Retain this draft' });
 for (let tick = 0; tick < 20; tick += 1) {
  await vi.waitFor(() => expect(f.host.pending()).toBeGreaterThan(0)); f.host.advance({ ms: 1000 });
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
 }
 await sending;
 expect(start).not.toHaveBeenCalled(); expect(f.session.getSnapshot().messages).toHaveLength(0);
 expect(f.session.getSnapshot().secureRefused).toBe(true); expect(f.session.getSnapshot().notice).toContain('draft is still here');
 const waiting = f.session.send({ text: 'Still waiting' }); await Promise.resolve(); f.session.dispose(); await waiting;
 expect(f.host.pending()).toBe(0);
});

it('preserves a definite server runtime refusal instead of claiming an unknown write', async () => {
 const host = testRuntime();
 const api = createHttpStudioApi({ baseUrl: 'http://localhost', runtime: host.runtime, observer: { observe() {} }, fetch: async () => new Response(JSON.stringify({ ok: false, error: { code: 'conflict', message: 'Selected runtime is not ready.', retryable: false } }), { status: 409 }) });
 expect(await api.start({ message: { id: 'message', role: 'user', text: 'Hello' }, signal: host.runtime.abort().signal })).toMatchObject({ ok: false, error: { code: 'conflict', message: 'Selected runtime is not ready.' } });
});

it('retains the confirmed title and shows a safe reason when rename fails', async () => {
 const f = setup({ override: {
  conversations: async () => ({ ok: true, value: { items: [{ conversationId: 'saved', title: 'Confirmed title', createdAt: 1000, updatedAt: 1000 }], cursor: null } }),
  renameConversation: async () => ({ ok: false, error: { code: 'unavailable', message: 'private-fixture-diagnostic', retryable: false } }),
 } });
 try {
  await f.session.refresh();
  await expect(f.session.renameConversation({ conversationId: 'saved', title: 'Unconfirmed title' })).rejects.toThrow('Chat rename failed');
  expect(f.session.getSnapshot().conversations[0].title).toBe('Confirmed title');
  expect(f.session.getSnapshot().secureNotice).toBe('Chat rename failed. Try again.');
  expect(JSON.stringify(f.session.getSnapshot())).not.toContain('private-fixture-diagnostic');
 } finally { f.session.dispose(); }
});

it.each([true, false])('reattaches after a stale frontend refusal and sends at most once more (recovers: %s)', async recovers => {
  const stale = { ok: false, error: { code: 'conflict', reason: 'frontend_attachment_stale', message: 'Stale frontend', retryable: true } } as const;
  const start = vi.fn<StudioApiPort['start']>().mockResolvedValueOnce(stale)
    .mockResolvedValueOnce(recovers ? { ok: true, value: { runId: 'run-1', status: 'pending', expiresAt: 11000 } } : stale);
  const reattachFrontend = vi.fn(async () => ({ sessionId: 'frontend-new', bindToken: 'fresh-token' }));
  const { session } = setup({ override: { start }, frontend: {
    frontendSessionId: () => 'frontend-old', frontendBindToken: () => 'old-token', reattachFrontend,
  } });
  const attachments = [{ path: 'asset', name: 'image.png', kind: 'image' as const, size: 20 }];
  const send = () => session.transport.startRun({ history: [{ id: 'draft', role: 'user', content: 'Check this image' }],
    attachments, signal: new AbortController().signal }, { onEvent() {}, onError() {}, onDone() {} });
  try {
    if (recovers) await expect(send()).resolves.toEqual({ runId: 'run-1' });
    else await expect(send()).rejects.toThrow('Couldn’t reconnect to Studio. Your message was not sent.');
    expect(reattachFrontend).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls.map(([input]) => [input.message.id, input.frontendSessionId, input.frontendBindToken, input.attachments])).toEqual([
      [start.mock.calls[0][0].message.id, 'frontend-old', 'old-token', attachments],
      [start.mock.calls[0][0].message.id, 'frontend-new', 'fresh-token', attachments],
    ]);
  } finally { session.dispose(); }
});

it('clears the stale history-load notice once the conversation list loads', async () => {
  let ready = false;
  const summary = { conversationId: 'saved', title: 'Saved chat', createdAt: 1000, updatedAt: 1000 };
  const f = setup({ override: {
    conversation: async () => ready ? { ok: true, value: { conversation: summary, messages: [], cursor: null } } : { ok: false, error: { code: 'unavailable', message: 'Connecting', retryable: true } },
    conversations: async () => ({ ok: true, value: { items: [summary], cursor: null } }) } });
  await f.session.selectConversation({ conversationId: 'saved' });
  expect(f.session.getSnapshot().notice).toBe('Conversation could not be safely loaded.');
  ready = true; await f.session.refreshHistory();
  expect(f.session.getSnapshot().notice).toBe('');
  f.session.dispose();
});

it.each([
  { context: { replyLength: "detailed" }, expected: "detailed" },
  { context: { replyLength: "enormous" }, expected: undefined },
])("sends the chosen reply length with the start request, not in the message ($context.replyLength)", async ({ context, expected }) => {
  const sent: Parameters<StudioApiPort["start"]>[0][] = [];
  const { session } = setup({ override: { async start(input) { sent.push(input); return { ok: true, value: { runId: "run-1", status: "pending", expiresAt: 11000 } }; } } });
  await session.transport.startRun({ history: [{ id: "question", role: "user", content: "Show my results." }], context, signal: new AbortController().signal }, { onEvent() {}, onError() {}, onDone() {} });
  expect(sent[0]?.replyLength).toBe(expected);
  expect(sent[0]?.message.text).toBe("Show my results.");
  session.dispose();
});

it("opens the new chat it splits off, and stays put when that chat cannot be made", async () => {
  const summary = { conversationId: "split-1", title: "Continue: a brief", createdAt: 1, updatedAt: 1 };
  const seeds: { title: string; summary: string }[] = [];
  const { session } = setup({ override: {
    async forkConversation(seed) { seeds.push(seed); return seeds.length === 1 ? { ok: true, value: summary } : { ok: false, error: { code: "unavailable", message: "Down", retryable: true } }; },
    async conversation() { return { ok: true, value: { conversation: summary, messages: [], cursor: null } }; },
  } });
  await session.forkConversation({ title: summary.title, summary: "You: a brief" });
  expect(session.getSnapshot().conversationId).toBe("split-1");
  await session.forkConversation({ title: summary.title, summary: "You: a brief" });
  expect(session.getSnapshot().notice).toBe("The assistant could not switch chats. Your current chat is still open.");
  expect(session.getSnapshot().conversationId).toBe("split-1");
  session.dispose();
});

it('restores the latest 200 saved messages across pages with their tool, card and failure records', async () => {
  const messages = Array.from({ length: 212 }, (_, index) => ({
    id: 'message-' + index, role: index % 2 ? 'assistant' as const : 'user' as const, text: 'Message ' + index,
  }));
  const last = { ...messages[211], runId: 'last-run', runStatus: 'failed' as const,
    approvalCardIds: ['last-card'], toolSteps: [
      { kind: 'request' as const, operationId: 'read', name: 'om_doc_read' },
      { kind: 'result' as const, operationId: 'read', status: 'failed' as const },
    ] };
  const read = vi.fn<NonNullable<StudioApiPort['conversation']>>(async ({ conversationId, cursor }) => {
    const offset = Number(cursor ?? 0);
    return { ok: true, value: {
      conversation: { conversationId, title: 'Planning', createdAt: 1, updatedAt: 2 },
      messages: [...messages.slice(0, -1), last].slice(offset, offset + 100),
      cursor: offset < 200 ? String(offset + 100) : null,
    } };
  });
  const { session } = setup({ override: { conversation: read } });
  try {
    await session.selectConversation({ conversationId: 'planning' });
    const restored = session.getSnapshot().messages;
    expect(restored.at(-1)).toEqual(last);
    expect(restored.map(message => message.id)).toEqual(messages.slice(-200).map(message => message.id));
    expect(read.mock.calls.map(([input]) => input.cursor)).toEqual([undefined, '100', '200']);
  } finally { session.dispose(); }
});

it('keeps the current transcript when a continuation fails or repeats its cursor', async () => {
  const { session } = setup({ override: {
    async conversation({ conversationId, cursor }) {
      if (cursor && conversationId === 'broken') return { ok: false, error: { code: 'unavailable', retryable: true, message: 'Offline' } };
      return { ok: true, value: {
        conversation: { conversationId, title: 'Planning', createdAt: 1, updatedAt: 2 },
        messages: [{ id: 'first', role: 'user', text: conversationId }],
        cursor: conversationId === 'original' ? null : 'more',
      } };
    },
  } });
  try {
    await session.selectConversation({ conversationId: 'original' });
    for (const conversationId of ['broken', 'repeated']) {
      await session.selectConversation({ conversationId });
      expect(session.getSnapshot()).toMatchObject({ conversationId: 'original', messages: [{ text: 'original' }] });
    }
  } finally { session.dispose(); }
});
