/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { RunHandlers } from '@jini-ai/chat';
import { writeAgentPluginChatState } from '@jini-ai/chat/react';
import { chatMaxImages, excludedAgentPluginLimit } from '@open-marketing/contracts';
import type { ChatAttachmentRef, ConversationSummary, RunEvent } from '@open-marketing/contracts';
import { createHttpStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { sampleCards } from '../src/shared/api/sample-data.js';
import { OMChatPane } from '../src/widgets/om-chat/OMChatPane.js';
import { statusNotice } from '../src/widgets/om-chat/dock-chrome.hooks.js';
import { testStudio } from './support/studio.js';
import { renderWithStudioUi as render } from './support/render.js';

afterEach(cleanup);

const runId = 'run-original';
const draft = 'Review the campaign summary.';
const conversation: ConversationSummary = {
  conversationId: 'chat-saved', title: 'Campaign review', createdAt: 1000, updatedAt: 1000,
};
const lostReceipt = {
  ok: false, acceptanceUnknown: true,
  error: { code: 'unavailable', message: 'Start receipt unavailable', retryable: true },
} as const;

function receipt(required: { runId: string }) {
  return { runId: required.runId, status: 'pending' as const, expiresAt: 61000, mode: 'model' as const };
}

function runEvent(required: { sequence: number; text?: string; runId?: string }): RunEvent {
  return {
    protocolVersion: 1, eventId: 'event-' + required.sequence, runId: required.runId ?? runId,
    sequence: required.sequence, correlationId: 'correlation', traceId: 'trace',
    kind: required.text === undefined ? 'ended' : 'delta',
    payload: required.text === undefined ? {} : { type: 'text_delta', text: required.text },
  };
}

function turn(required: { text: string }) {
  return {
    history: [{ id: 'draft', role: 'user' as const, content: required.text }],
    signal: new AbortController().signal,
  };
}

function displayRecorder() {
  const deltas: string[] = [];
  const onDone = vi.fn<RunHandlers['onDone']>();
  const onError = vi.fn<RunHandlers['onError']>();
  const handlers: RunHandlers = {
    onEvent(event) { if (event.kind === 'text') deltas.push(event.text); },
    onDone,
    onError,
  };
  return { deltas, onDone, onError, handlers };
}

it('delivers two live pages in order and ignores a replay at the page boundary', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const display = displayRecorder();
  const nextPage = Promise.withResolvers<void>();
  const replay = runEvent({ sequence: 2, text: 'second ' });
  api.start = async () => ({ ok: true, value: receipt({ runId }) });
  api.events = async function* () {
    yield { ok: true, value: runEvent({ sequence: 1, text: 'First, ' }), more: true };
    yield { ok: true, value: replay };
    await nextPage.promise;
    yield { ok: true, value: replay, more: true };
    yield { ok: true, value: runEvent({ sequence: 3, text: 'and third.' }) };
    yield { ok: true, value: runEvent({ sequence: 4 }) };
  };
  try {
    await session.transport.startRun(turn({ text: draft }), display.handlers);
    await vi.waitFor(() => expect(display.deltas).toEqual(['First, ', 'second ']));
    expect(session.getSnapshot().status).toBe('running');
    expect(display.onDone).not.toHaveBeenCalled();
    nextPage.resolve();
    await vi.waitFor(() => expect(display.onDone).toHaveBeenCalledTimes(1));
    expect(display.deltas).toEqual(['First, ', 'second ', 'and third.']);
    expect(session.getSnapshot().messages.at(-1)).toMatchObject({ role: 'assistant', text: 'First, second and third.' });
    expect(session.getSnapshot().status).toBe('complete');
  } finally { nextPage.resolve(); host.dispose(); }
});

it('keeps earlier text and refuses an entire later HTTP page with a sequence gap', async () => {
  const host = testStudio();
  const { api, session, runtime } = host.props;
  const display = displayRecorder();
  const cursors: (string | null)[] = [];
  const http = createHttpStudioApi({
    baseUrl: 'https://fixture.test', runtime, observer: { observe() {} },
    async fetch(url) {
      const after = new URL(String(url)).searchParams.get('after');
      cursors.push(after);
      const events = after === '0'
        ? [runEvent({ sequence: 1, text: 'Earlier text.' })]
        : [runEvent({ sequence: 2, text: 'Partial next page.' }), runEvent({ sequence: 4 })];
      return Response.json({ ok: true, value: { runId, status: after === '0' ? 'running' : 'completed', events } });
    },
  });
  api.start = async () => ({ ok: true, value: receipt({ runId }) });
  api.events = http.events;
  try {
    await session.transport.startRun(turn({ text: draft }), display.handlers);
    await vi.waitFor(() => {
      expect(display.deltas).toEqual(['Earlier text.']);
      expect(host.timer.pending()).toBe(3); // Run deadline, no-progress hint and next page poll.
    });
    host.timer.advance({ ms: 1000 });
    await vi.waitFor(() => expect(display.onDone).toHaveBeenCalledTimes(1));
    expect(cursors).toEqual(['0', '1']);
    expect(display.deltas).toEqual(['Earlier text.']);
    expect(display.onError).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot()).toMatchObject({ status: 'unavailable', notice: expect.stringContaining('unconfirmed') });
    expect(session.getSnapshot().messages.at(-1)?.text).toBe('Earlier text.');
  } finally { host.dispose(); }
});

it('recovers a lost receipt by message ID on a later page of the selected chat', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const display = displayRecorder();
  const read = vi.fn<NonNullable<typeof api.conversation>>();
  const start = vi.fn<typeof api.start>().mockResolvedValue(lostReceipt);
  api.start = start;
  api.conversation = read;
  read.mockResolvedValueOnce({ ok: true, value: { conversation, cursor: null, messages: [] } });
  read.mockImplementation(async ({ cursor }) => {
    const messageId = start.mock.calls[0][0].message.id;
    return { ok: true, value: { conversation, cursor: cursor ? null : 'next-history-page', messages: [
      { role: 'user', id: cursor ? 'om-chat-send-' + messageId + ':' + runId : 'om-chat-send-other:run-decoy', text: draft },
    ] } };
  });
  const watched: string[] = [];
  api.events = async function* (input) {
    watched.push(input.runId);
    yield { ok: true, value: runEvent({ sequence: 1, text: 'Recovered reply.' }) };
    yield { ok: true, value: runEvent({ sequence: 2 }) };
  };
  try {
    await session.selectConversation({ conversationId: conversation.conversationId });
    read.mockClear();
    expect(await session.transport.startRun(turn({ text: draft }), display.handlers)).toEqual({ runId });
    await vi.waitFor(() => expect(display.onDone).toHaveBeenCalledTimes(1));
    expect(read.mock.calls.map(([input]) => [input.conversationId, input.cursor])).toEqual([
      [conversation.conversationId, undefined], [conversation.conversationId, 'next-history-page'],
    ]);
    expect(watched).toEqual([runId]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().messages.map(message => message.text)).toEqual([draft, 'Recovered reply.']);
  } finally { host.dispose(); }
});

it('reattaches after the start deadline even if the accepted chat already entered the sidebar list', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const display = displayRecorder();
  const start = vi.fn<typeof api.start>(() => new Promise(() => {}));
  api.start = start;
  api.conversations = async () => ({ ok: true, value: { items: [conversation], cursor: null } });
  api.conversation = async () => ({ ok: true, value: { conversation, cursor: null, messages: [
    { role: 'user', id: 'om-chat-send-' + start.mock.calls[0][0].message.id + ':' + runId, text: draft },
  ] } });
  api.events = async function* () {
    yield { ok: true, value: runEvent({ sequence: 1, text: 'Accepted reply.' }) };
    yield { ok: true, value: runEvent({ sequence: 2 }) };
  };
  try {
    await session.refreshHistory();
    const started = session.transport.startRun(turn({ text: draft }), display.handlers);
    void started.catch(() => { /* The test controls settlement explicitly after checking the blocked start. */ return undefined; });
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    host.timer.advance({ ms: 15000 });
    await vi.waitFor(() => expect(session.getSnapshot().conversationId).toBe(conversation.conversationId));
    expect(await started).toEqual({ runId });
    await vi.waitFor(() => expect(display.onDone).toHaveBeenCalledTimes(1));
    console.info('speed-1208 Studio recovered at the simulated 15000 ms POST deadline');
    expect(session.getSnapshot().messages.map(message => message.text)).toEqual([draft, 'Accepted reply.']);
  } finally { host.dispose(); }
});

it.each([lostReceipt, { ...lostReceipt, error: { ...lostReceipt.error, code: 'protocol_mismatch' as const,
  incidentId: 'fixture-trace', message: 'Run service returned an invalid receipt. (Incident ID: fixture-trace)' } }])(
'reports an unconfirmed start with its diagnostic when history matches only the text and an assistant ID', async rejection => {
  const host = testStudio();
  const { api, session } = host.props;
  const display = displayRecorder();
  const start = vi.fn<typeof api.start>().mockResolvedValue(rejection);
  const list = vi.fn<NonNullable<typeof api.conversations>>().mockResolvedValue({ ok: true, value: { items: [conversation], cursor: null } });
  const events = vi.fn(api.events);
  api.start = start;
  api.conversations = list;
  api.events = events;
  api.conversation = async () => ({ ok: true, value: { conversation, cursor: null, messages: [
    { role: 'user', id: 'om-chat-send-other:run-decoy', text: draft },
    { role: 'assistant', id: 'om-chat-send-' + start.mock.calls[0][0].message.id + ':' + runId, text: draft },
  ] } });
  try {
    const refusal = expect(session.transport.startRun(turn({ text: draft }), display.handlers))
      .rejects.toThrow(/couldn't confirm your message/i);
    await vi.waitFor(() => {
      expect(list).toHaveBeenCalledTimes(1);
      expect(host.timer.pending()).toBe(2); // Recovery deadline and next history read.
    });
    host.timer.advance({ ms: 45000 });
    await refusal;
    expect(start).toHaveBeenCalledTimes(1);
    expect(events).not.toHaveBeenCalled();
    expect(session.getSnapshot().transcriptNotice).toContain(rejection.error.message);
    expect(session.getSnapshot()).toMatchObject({
      status: 'unavailable', conversationId: null, transcriptNotice: expect.stringContaining('Check saved chat'),
    });
  } finally { host.dispose(); }
});

it('keeps observing until a terminal event wins over the pending cancellation', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const display = displayRecorder();
  const late = Promise.withResolvers<void>();
  const observeSignal = Promise.withResolvers<AbortSignal>();
  const acknowledgement = Promise.withResolvers<Awaited<ReturnType<typeof api.cancel>>>();
  const cancel = vi.fn<typeof api.cancel>().mockReturnValue(acknowledgement.promise);
  api.start = async () => ({ ok: true, value: receipt({ runId }) });
  api.cancel = cancel;
  api.events = async function* ({ signal }) {
    yield { ok: true, value: runEvent({ sequence: 1, text: 'Visible before Stop.' }) };
    observeSignal.resolve(signal);
    await late.promise;
    yield { ok: true, value: runEvent({ sequence: 2, text: 'Late text.' }) };
    yield { ok: true, value: runEvent({ sequence: 3 }) };
  };
  try {
    await session.transport.startRun(turn({ text: draft }), display.handlers);
    const signal = await observeSignal.promise;
    const stopping = session.cancel();
    expect(signal.aborted).toBe(false);
    expect(session.getSnapshot().status).toBe('running');
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ runId, reason: 'owner', signal: expect.any(AbortSignal) });
    await session.cancel();
    late.resolve();
    await vi.waitFor(() => expect(display.onDone).toHaveBeenCalledTimes(1));
    acknowledgement.resolve({ ok: true, value: { runId, status: 'requested' } });
    await stopping;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().status).toBe('complete');
    expect(display.deltas).toEqual(['Visible before Stop.', 'Late text.']);
  } finally { late.resolve(); acknowledgement.resolve({ ok: true, value: { runId, status: 'requested' } }); host.dispose(); }
});

it('does not attach a recovered run after the owner cancels the unconfirmed start', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const display = displayRecorder();
  const historyRead = Promise.withResolvers<void>();
  const saved = Promise.withResolvers<void>();
  const start = vi.fn<typeof api.start>().mockResolvedValue(lostReceipt);
  const events = vi.fn(api.events);
  api.start = start;
  api.events = events;
  api.conversations = async () => ({ ok: true, value: { items: [conversation], cursor: null } });
  api.conversation = async () => {
    historyRead.resolve();
    await saved.promise;
    return { ok: true, value: { conversation, cursor: null, messages: [
      { role: 'user', id: 'om-chat-send-' + start.mock.calls[0][0].message.id + ':' + runId, text: draft },
    ] } };
  };
  try {
    const refusal = expect(session.transport.startRun(turn({ text: draft }), display.handlers))
      .rejects.toThrow('Local request cancelled.');
    await historyRead.promise;
    await session.cancel();
    saved.resolve();
    await refusal;
    expect(session.getSnapshot().status).toBe('cancelled');
    expect(session.currentRun()).toBeNull();
    expect(events).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledTimes(1);
  } finally { saved.resolve(); host.dispose(); }
});

function submitDraft(required: { text: string; user: ReturnType<typeof userEvent.setup> }) {
  fireEvent.change(screen.getByPlaceholderText('Ask the assistant to do something…'), { target: { value: required.text } });
  return required.user.click(screen.getByRole('button', { name: 'Send' }));
}

it('removes a cancelled queued draft and sends the replacement once after completion', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const first = Promise.withResolvers<void>();
  const starts: string[] = [];
  api.start = async ({ message }) => {
    starts.push(message.text);
    return { ok: true, value: receipt({ runId: 'run-' + starts.length }) };
  };
  api.events = async function* (input) {
    yield { ok: true, value: runEvent({ sequence: 1, runId: input.runId, text: 'Reply from ' + input.runId }) };
    if (input.runId === 'run-1') await first.promise;
    yield { ok: true, value: runEvent({ sequence: 2, runId: input.runId }) };
  };
  try {
    const user = userEvent.setup();
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }));
    await submitDraft({ text: 'Start the review', user });
    await screen.findByText('Reply from run-1');
    await submitDraft({ text: 'Discard this draft', user });
    const queued = await screen.findByTestId('chat-pane-queued');
    expect(queued.textContent).toContain('Discard this draft');
    await user.click(within(queued).getByRole('button', { name: 'Remove queued message' }));
    expect(screen.queryByTestId('chat-pane-queued')).toBeNull();
    await submitDraft({ text: 'Send this replacement', user });
    expect((await screen.findByTestId('chat-pane-queued')).textContent).toContain('Send this replacement');
    expect(starts).toEqual(['Start the review']);
    await act(async () => { first.resolve(); });
    await screen.findByText('Reply from run-2');
    expect(starts).toEqual(['Start the review', 'Send this replacement']);
    expect(session.getSnapshot().messages.map(message => message.text)).not.toContain('Discard this draft');
  } finally { first.resolve(); cleanup(); host.dispose(); }
});

function switchFixture({ outcome }: { outcome: 'switch' | 'failed' | 'draft' | 'queued' | 'cancelled' | 'foreign' | 'stale' | 'unrelated' }) {
  const host = testStudio({ frontendSessionId: () => 'studio' });
  const { api } = host.props;
  const end = Promise.withResolvers<void>(), load = Promise.withResolvers<void>();
  const starts: (string | undefined)[] = [];
  api.start = async ({ conversationId }) => {
    starts.push(conversationId);
    return { ok: true, value: { ...receipt({ runId: 'run-' + starts.length }), conversationId: conversationId ?? 'original' } };
  };
  const target = { kind: 'open-conversation', conversationId: 'target' };
  const result: RunEvent = { ...runEvent({ sequence: 3, runId: 'run-1' }), kind: 'tool_result',
    payload: { type: 'tool_result', operationId: 'open', result: { status: 'completed', output: { navigation: target } } } };
  api.events = async function* (input): ReturnType<typeof api.events> {
    if (input.runId !== 'run-1') { yield { ok: true, value: runEvent({ ...input, sequence: 1 }) }; return; }
    yield { ok: true, value: { ...runEvent({ ...input, sequence: 1 }), kind: 'tool_requested',
      payload: { type: 'tool_requested', call: { name: outcome === 'unrelated' ? 'om_conversations_get' : 'om_conversations_open', operationId: 'open', input: { conversationId: 'target' } } } } };
    yield { ok: true, value: { ...runEvent({ ...input, sequence: 2 }), kind: 'tool_result',
      payload: { type: 'confirmation_resolved', cardId: 'open-card', operationId: 'open', status: 'completed' } } };
    yield { ok: true, value: outcome === 'foreign' ? { ...result, runId: 'foreign' } : result };
    yield { ok: true, value: outcome === 'stale' ? { ...result, eventId: 'stale-completion' } : result };
    yield { ok: true, value: runEvent({ ...input, sequence: 4, text: 'Final reply in the original chat' }) };
    await end.promise;
    const terminal = runEvent({ ...input, sequence: 5 });
    yield { ok: true, value: outcome === 'cancelled' ? { ...terminal, kind: 'cancelled' } : terminal };
  };
  api.conversation = vi.fn<NonNullable<typeof api.conversation>>(async ({ conversationId }) => {
    await load.promise;
    return { ok: true, value: { conversation: { ...conversation, conversationId: outcome === 'failed' ? 'foreign' : conversationId },
      messages: [{ id: 'saved-target', role: 'assistant', text: 'Saved target transcript' }], cursor: null } };
  });
  return { host, starts, end, load, read: api.conversation };
}

it('shows the final reply before switching to the saved transcript and sends the next turn there', async () => {
  const f = switchFixture({ outcome: 'switch' });
  const user = userEvent.setup();
  try {
    render(createElement(OMChatPane, { ...f.host.props, sample: true, available: true, open: true, toggle() {} }));
    await submitDraft({ text: 'Open the target chat', user });
    await screen.findByText('Final reply in the original chat');
    await act(async () => { f.end.resolve(); });
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Final reply in the original chat')).toBeTruthy();
    await act(async () => { f.load.resolve(); });
    await screen.findByText('Saved target transcript');
    await submitDraft({ text: 'This is for the target chat', user });
    expect(f.starts).toEqual([undefined, 'target']);
  } finally { f.end.resolve(); f.load.resolve(); f.host.dispose(); }
});

it('keeps an owner send on the original chat while the automatic history read is pending', async () => {
  const f = switchFixture({ outcome: 'switch' });
  const user = userEvent.setup();
  try {
    render(createElement(OMChatPane, { ...f.host.props, sample: true, available: true, open: true, toggle() {} }));
    await submitDraft({ text: 'Open the target chat', user });
    await screen.findByText('Final reply in the original chat');
    await act(async () => { f.end.resolve(); });
    expect(f.read).toHaveBeenCalledTimes(1);
    await submitDraft({ text: 'Stay here for this turn', user });
    await act(async () => { f.load.resolve(); });
    expect(f.starts).toEqual([undefined, 'original']);
    expect(screen.queryByText('Saved target transcript')).toBeNull();
  } finally { f.end.resolve(); f.load.resolve(); f.host.dispose(); }
});

it.each(['failed', 'draft', 'queued', 'cancelled', 'foreign', 'stale', 'unrelated'] as const)('keeps chat identity when navigation is %s', async outcome => {
  const f = switchFixture({ outcome });
  const user = userEvent.setup();
  try {
    render(createElement(OMChatPane, { ...f.host.props, sample: true, available: true, open: true, toggle() {} }));
    await submitDraft({ text: 'Open the target chat', user });
    if (outcome === 'foreign' || outcome === 'stale') {
      await vi.waitFor(() => expect(f.host.props.session.getSnapshot().status).toBe('unavailable'));
    } else {
      await screen.findByText('Final reply in the original chat');
      if (outcome === 'draft') fireEvent.change(screen.getByPlaceholderText('Ask the assistant to do something…'), { target: { value: 'Keep drafting here' } });
      if (outcome === 'queued') {
        await submitDraft({ text: 'Keep this follow-up here', user });
        expect((await screen.findByTestId('chat-pane-queued')).textContent).toContain('Keep this follow-up here');
      }
      await act(async () => { f.end.resolve(); f.load.resolve(); });
      expect(f.host.props.session.getSnapshot().messages).toContainEqual(expect.objectContaining({ text: 'Final reply in the original chat' }));
    }
    if (outcome === 'queued') await vi.waitFor(() => expect(f.starts).toEqual([undefined, 'original']));
    expect(f.host.props.session.getSnapshot().conversationId).toBe('original');
    expect(f.read).toHaveBeenCalledTimes(outcome === 'failed' ? 1 : 0);
  } finally { f.end.resolve(); f.load.resolve(); f.host.dispose(); }
});

function tooManyImages(): ChatAttachmentRef[] {
  return Array.from({ length: chatMaxImages + 1 }, (_, index) => ({
    path: 'image-' + index, name: 'shot-' + index + '.png', kind: 'image', size: 10,
  }));
}

it('rejects a malformed attachment before reporting the image count or add-on selection', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const display = displayRecorder();
  const start = vi.fn(api.start);
  api.start = start;
  const images = tooManyImages();
  images[4] = { ...images[4], size: 0 };
  try {
    await expect(session.transport.startRun({
      ...turn({ text: draft }), attachments: images, context: { pluginInstructions: ['x'.repeat(401)] },
    }, display.handlers)).rejects.toThrow('Invalid attachment.');
    expect(start).not.toHaveBeenCalled();
    expect(session.getSnapshot()).toMatchObject({ status: 'idle', messages: [] });
  } finally { host.dispose(); }
});

it('reports the image limit before add-on validation or secure token ingress', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const display = displayRecorder();
  const tokenPaste = vi.fn<NonNullable<typeof api.tokenPaste>>();
  const start = vi.fn(api.start);
  api.start = start;
  api.tokenPaste = tokenPaste;
  try {
    const payload = { ...turn({ text: 'fixture' + 'A'.repeat(60) }), attachments: tooManyImages() };
    await expect(session.transport.startRun({
      ...payload, context: { pluginInstructions: ['x'.repeat(401)] },
    }, display.handlers)).rejects.toThrow('Send at most 100 images per turn.');
    await expect(session.transport.startRun(payload, display.handlers)).rejects.toThrow('Send at most 100 images per turn.');
    expect(tokenPaste).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(session.getSnapshot()).toMatchObject({ status: 'idle', messages: [] });
  } finally { host.dispose(); }
});

it('keeps a silent turn attached and clears recovery when progress returns', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const display = displayRecorder();
  const release = Promise.withResolvers<void>();
  api.start = async () => ({ ok: true, value: { ...receipt({ runId }), expiresAt: 240_000 } });
  api.events = async function* () {
    yield { ok: true, value: runEvent({ sequence: 1, text: 'Checked the saved records.' }) };
    await release.promise;
    yield { ok: true, value: runEvent({ sequence: 2, text: ' No change was needed.' }) };
    yield { ok: true, value: runEvent({ sequence: 3 }) };
  };
  try {
    await session.transport.startRun(turn({ text: draft }), display.handlers);
    await vi.waitFor(() => expect(display.deltas).toHaveLength(1));
    host.timer.advance({ ms: 59_000 });
    expect(session.getSnapshot().waitingForProgress).not.toBe(true);
    host.timer.advance({ ms: 1001 });
    expect(session.getSnapshot()).toMatchObject({ status: 'running', waitingForProgress: true });
    expect(session.currentRun()?.runId).toBe(runId);
    release.resolve();
    await vi.waitFor(() => expect(session.getSnapshot()).toMatchObject({ status: 'complete', waitingForProgress: false }));
    expect(display.onDone).toHaveBeenCalledTimes(1);
  } finally { release.resolve(); host.dispose(); }
});

it('keeps a confirmed interruption visible without assistant text', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const display = displayRecorder();
  api.start = async () => ({ ok: true, value: receipt({ runId }) });
  api.events = async function* () {
    yield { ok: true, value: { ...runEvent({ sequence: 1 }), kind: 'error', payload: { code: 'unavailable' } } };
  };
  try {
    await session.transport.startRun(turn({ text: draft }), display.handlers);
    await vi.waitFor(() => expect(display.onDone).toHaveBeenCalledTimes(1));
    expect(statusNotice({ state: session.getSnapshot() })).toBe('This response was interrupted. Check Activity before trying again.');
    expect(display.deltas).toEqual([]);
  } finally { host.dispose(); }
});

it('retains a partial answer and clears its approval when the stream port reports a failure', async () => {
  const host = testStudio();
  const { api, session, runtime } = host.props;
  const card = sampleCards({ clock: runtime.clock })[0];
  const approval = Promise.withResolvers<void>();
  const interrupted = Promise.withResolvers<void>();
  api.start = async () => ({ ok: true, value: receipt({ runId }) });
  api.events = async function* () {
    yield { ok: true, value: runEvent({ sequence: 1, text: 'Partial reply.' }) };
    yield { ok: true, value: { ...runEvent({ sequence: 2 }), kind: 'tool_requested', payload: { type: 'confirmation', card } } };
    approval.resolve();
    await interrupted.promise;
    yield { ok: false, error: { code: 'unavailable', message: 'Private transport diagnostic', retryable: true } };
  };
  try {
    const sending = session.send({ text: draft });
    await approval.promise;
    expect(session.getSnapshot().cards).toEqual([card]);
    expect(statusNotice({ state: session.getSnapshot() })).toBe('Waiting for your approval');
    expect(host.timer.pending()).toBe(1);
    interrupted.resolve();
    await sending;
    const state = session.getSnapshot();
    expect(state.status).toBe('unavailable');
    expect(state.notice).toBe('Run stream unavailable. External outcomes are unconfirmed.');
    expect(state.cards).toEqual([]);
    expect(state.messages.at(-1)).toEqual({ id: runId + '-reply', role: 'assistant', text: 'Partial reply.' });
    expect(session.currentRun()).toBeNull();
    expect(host.timer.pending()).toBe(0);
  } finally { interrupted.resolve(); host.dispose(); }
});

function stopFixture() {
  const host = testStudio();
  const { api, session } = host.props;
  const observing = Promise.withResolvers<AbortSignal>();
  const terminal = Promise.withResolvers<void>();
  api.start = async () => ({ ok: true, value: receipt({ runId }) });
  api.events = async function* ({ signal }) {
    observing.resolve(signal);
    await terminal.promise;
    yield { ok: true, value: runEvent({ sequence: 1 }) };
  };
  const sending = session.send({ text: draft });
  return { host, api, session, observing, terminal, sending };
}

const missingStopReceipt = { ok: false, error: { code: 'unavailable', message: 'No receipt', retryable: true } } as const;
const terminalStopReceipt = { ok: true, value: { runId, status: 'cancelled' } } as const;
const stopCases = [
  { label: 'foreign', cancel: async () => ({ ok: true, value: { runId: 'foreign', status: 'cancelled' } }) },
  { label: 'failed', cancel: async () => missingStopReceipt },
  { label: 'throwing', cancel: async () => { throw new Error('Cancel connection dropped'); } },
] satisfies { label: string; cancel: StudioApiPort['cancel'] }[];

it.each(stopCases)('keeps observing after a $label stop receipt and permits a valid retry', async ({ cancel }) => {
  const f = stopFixture();
  const stop = vi.fn<StudioApiPort['cancel']>(async () => terminalStopReceipt).mockImplementationOnce(cancel);
  f.api.cancel = stop;
  try {
    const signal = await f.observing.promise;
    await f.session.cancel();
    const state = f.session.getSnapshot();
    expect(state.status).toBe('running');
    expect(state.cancellationNotice).toBe('Cancellation could not be confirmed.');
    expect(signal.aborted).toBe(false);
    await f.session.cancel();
    expect(stop.mock.calls.map(([input]) => [input.runId, input.reason])).toEqual([[runId, 'owner'], [runId, 'owner']]);
    expect(signal.aborted).toBe(true);
    expect(f.session.getSnapshot().status).toBe('cancelled');
    expect(f.session.getSnapshot().notice).toBe('This run stopped before it finished. Anything it already started may still have gone through, so check Activity before you send a message to try again.');
    expect(f.session.currentRun()).toBeNull();
    f.terminal.resolve();
    await f.sending;
    expect(f.session.getSnapshot().status).toBe('cancelled');
  } finally { f.terminal.resolve(); f.host.dispose(); }
});

it('retries history after a failed recovery read and reattaches without posting twice', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const start = vi.fn<typeof api.start>(async () => lostReceipt);
  const failedRead = Promise.withResolvers<void>();
  const events = vi.fn<StudioApiPort['events']>(async function* () {
    yield { ok: true, value: runEvent({ sequence: 1, text: 'Recovered reply.' }) };
    yield { ok: true, value: runEvent({ sequence: 2 }) };
  });
  api.start = start;
  api.events = events;
  api.conversations = async () => ({ ok: true, value: { items: [conversation], cursor: null } });
  api.conversation = vi.fn<NonNullable<StudioApiPort['conversation']>>(async () => ({
    ok: true, value: { conversation, cursor: null, messages: [
      { id: 'om-chat-send-' + start.mock.calls[0][0].message.id + ':' + runId, role: 'user', text: draft },
    ] },
  })).mockImplementationOnce(async () => { failedRead.resolve(); throw new Error('History connection dropped'); });
  try {
    const sending = session.send({ text: draft });
    await failedRead.promise;
    await vi.waitFor(() => expect(host.timer.pending()).toBe(2));
    expect(session.getSnapshot().notice).toBe('Still starting… Checking saved chat for your message.');
    expect(events).not.toHaveBeenCalled();
    host.timer.advance({ ms: 3000 });
    await sending;
    expect(start).toHaveBeenCalledTimes(1);
    expect(api.conversation).toHaveBeenCalledTimes(2);
    expect(events.mock.calls.map(([input]) => [input.runId, input.after])).toEqual([[runId, 0]]);
    expect(session.getSnapshot().notice).toBe('Response complete. No action result is implied by an approval.');
    expect(session.getSnapshot().messages.at(-1)?.text).toBe('Recovered reply.');
  } finally { host.dispose(); }
});

it('forwards only the latest valid plugin exclusions from Jini for the selected chat', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const start = vi.fn<typeof api.start>(async () => ({ ok: true, value: receipt({ runId }) }));
  api.start = start;
  api.events = async function* () { yield { ok: true, value: runEvent({ sequence: 1 }) }; };
  api.conversation = async () => ({ ok: true, value: { conversation, messages: [], cursor: null } });
  const ids = Array.from({ length: excludedAgentPluginLimit + 1 }, (_, index) => 'guide-' + index);
  const originalStorage = Object.entries(window.localStorage);
  writeAgentPluginChatState({ conversationId: conversation.conversationId,
    state: { decision: null, excluded: [...ids, ids[1], '', 'x'.repeat(257)] } });
  try {
    await session.selectConversation({ conversationId: conversation.conversationId });
    await session.send({ text: draft });
    expect(start.mock.calls.map(([input]) => ({ id: input.conversationId, exclusions: input.excludedAgentPluginIds })))
      .toEqual([{ id: conversation.conversationId, exclusions: ids.slice(1) }]);
  } finally {
    window.localStorage.clear();
    for (const [key, value] of originalStorage) window.localStorage.setItem(key, value);
    host.dispose();
  }
});

it('projects friendly running tool titles with their original operation IDs', async () => {
  const host = testStudio();
  const { api, session } = host.props;
  const display = displayRecorder();
  const onEvent = vi.fn();
  api.start = async () => ({ ok: true, value: receipt({ runId }) });
  api.events = async function* () {
    const contacts: RunEvent = { ...runEvent({ sequence: 1 }), kind: 'tool_requested',
      payload: { type: 'tool_requested', call: { name: 'om_contacts_resolve', operationId: 'contacts', input: {} } } };
    yield { ok: true, value: contacts };
    yield { ok: true, value: { ...runEvent({ sequence: 2 }), kind: 'tool_requested',
      payload: { type: 'tool_requested', displayName: 'Image generation', call: { name: 'mcp_aabb_generate_image', operationId: 'image', input: {} } } } };
    yield { ok: true, value: runEvent({ sequence: 3 }) };
  };
  try {
    await session.transport.startRun(turn({ text: draft }), { ...display.handlers, onEvent });
    await vi.waitFor(() => expect(display.onDone).toHaveBeenCalledTimes(1));
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tool_use', id: 'contacts', name: 'Contacts Resolve', title: 'Contacts Resolve' }));
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tool_use', id: 'image', name: 'Image generation', title: 'Image generation' }));
  } finally { host.dispose(); }
});
