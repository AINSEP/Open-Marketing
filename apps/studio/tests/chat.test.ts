/** @vitest-environment jsdom */
import { afterEach, it, expect, vi } from "vitest";
import { createElement } from "react";
import type { AssistantSettings } from "@open-marketing/contracts";
import { renderHook, screen, cleanup, act, fireEvent, waitFor, within } from "@testing-library/react";
import { renderWithStudioUi as render } from './support/render.js';
import { userEvent } from "@testing-library/user-event";
import { Shell } from "../src/app/shell/Shell.js";
import { OMChatPane } from '../src/widgets/om-chat/OMChatPane.js';
import { useOMChatPane } from "../src/widgets/om-chat/OMChatPane.hooks.js";
import { useConversationDraft, useDockDraft } from '../src/widgets/om-chat/dock-draft.hooks.js';
import { testStudio, TestChatProviders } from "./support/studio.js";
import { createHttpStudioApi } from '../src/shared/api/index.js';
import { rememberChatHistory, restoreChatHistory } from '../src/app/shell/chat-history.js';
import { testRuntime } from './support/runtime.js';
import { currentRoute } from '../src/shared/ui/route-location.js';

afterEach(() => { cleanup(); localStorage.clear(); });
it('mounts the connected Studio shell with the assistant closed', async () => {
  const host = testStudio();
  const api = { ...host.props.api, async snapshot(input: Parameters<typeof host.props.api.snapshot>[0]) {
    const result = await host.props.api.snapshot(input);
    return result.ok ? { ok: true as const, value: { ...result.value, mode: 'connected' as const } } : result;
  } };
  try {
    render(createElement(Shell, { ...host.props, api }));
    expect(await screen.findByRole('navigation', { name: 'Features' })).toBeDefined();
    expect(screen.queryByText('Server connected')).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Features' })).toBeDefined();
    expect(screen.queryByRole('complementary', { name: 'Assistant' })).toBeNull();
    expect(screen.queryByPlaceholderText('Ask the assistant to do something…')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open assistant' }));
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBeDefined();
  } finally { host.dispose(); }
});

it("a sample chat requests native navigation and acknowledges only the rendered canvas", async () => {
  const host = testStudio();
  try {
    const user = userEvent.setup(); render(createElement(Shell, host.props));
    await screen.findByRole("heading", { name: "What do you want to do?", level: 2 });
    await user.click(screen.getByRole("button", { name: "Open assistant" }));
    await user.type(screen.getByPlaceholderText("Ask the assistant to do something…"), "open campaigns");
    await user.click(screen.getByRole("button", { name: "Send" }));
    for (let index = 0; index < 4; index += 1) await act(async () => { host.timer.advance({ ms: 450 }); });
    expect(screen.getByRole("heading", { name: "Campaigns", level: 1 })).toBeDefined();
    expect(screen.getByText("Opened campaigns in this browser.")).toBeDefined();
    expect(host.props.session.getSnapshot().navigation).toEqual({ status: "completed", actionId: expect.any(String), target: "campaigns" });
  } finally { host.dispose(); }
});

it('closing the dock preserves the Jini draft; New chat resets it', async () => {
  const host = testStudio();
  try {
    render(createElement(Shell, host.props));
    await screen.findByRole('heading', { name: 'What do you want to do?', level: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'Open assistant' }));
    const dock = within(screen.getByRole('complementary', { name: 'Assistant' }));
    fireEvent.click(dock.getByRole('button', { name: 'Choose agent' }));
    fireEvent.click(screen.getByRole('radio', { name: /Sample provider A/ }));
    await dock.findByRole('button', { name: 'Model: Sample Large' });
    const composer = dock.getByPlaceholderText<HTMLTextAreaElement>('Ask the assistant to do something…');
    expect(composer.disabled).toBe(false);
    fireEvent.change(composer, { target: { value: 'Keep this draft' } });
    expect(composer.value).toBe('Keep this draft');
    fireEvent.click(screen.getByRole('button', { name: 'Close assistant' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open assistant' }));
    expect(dock.getByDisplayValue('Keep this draft')).toBe(composer);
    fireEvent.click(dock.getByRole('button', { name: 'Chat history' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New' })); });
    expect(dock.queryByDisplayValue('Keep this draft')).toBeNull();
    expect(host.props.session.getSnapshot().conversationId).toBeNull();
    expect(await dock.findByRole('button', { name: 'Reasoning: Medium' })).toBeDefined();
    expect(await dock.findByRole('button', { name: 'Model: Sample Large' })).toBeDefined();
    expect(screen.queryByText(/coming soon/i)).toBeNull();
  } finally { host.dispose(); }
}, 30_000);

it('Escape closes history and keeps the assistant open', async () => {
  const host = testStudio();
  try {
    const user = userEvent.setup(); render(createElement(Shell, host.props));
    await user.click(await screen.findByRole('button', { name: 'Open assistant' }));
    const trigger = screen.getByRole('button', { name: 'Chat history' });
    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(trigger);
    await user.keyboard('{Escape}');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBeTruthy();
    expect(document.activeElement).toBe(trigger);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Assistant' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open assistant' }));
  } finally { host.dispose(); }
});

it('distinguishes the UTF-8 prompt cap from the JSON body cap in Studio', async () => {
  const { runtime } = testRuntime();
  const receipt = { ok: true, value: { runId: 'run', status: 'requested', expiresAt: 2000 } };
  const wireLimit = { ok: false, error: { code: 'limit_exceeded', message: 'Request body exceeds route limit', retryable: false } };
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(receipt)).mockResolvedValueOnce(Response.json(receipt))
    .mockResolvedValueOnce(Response.json(wireLimit, { status: 413 }));
  const api = createHttpStudioApi({ baseUrl: 'https://fixture.test', runtime, fetch, observer: { observe() {} } });
  const start = (input: { text: string }) => api.start({ message: { id: 'msg', role: 'user', text: input.text }, signal: runtime.abort().signal });
  const promptError = { ok: false, error: { code: 'invalid_input', message: 'Prompt must contain text and be at most 65,536 UTF-8 bytes.', retryable: false } };
  expect(await start({ text: '界'.repeat(21846) })).toEqual(promptError);
  expect(await start({ text: ' \n ' })).toEqual(promptError);
  expect(fetch).not.toHaveBeenCalled();
  expect(await start({ text: 'a'.repeat(65536) })).toEqual(receipt);
  expect(await start({ text: '😀'.repeat(16384) })).toEqual(receipt);
  expect(await start({ text: '\n'.repeat(65535) + 'a' })).toEqual(wireLimit);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('names the rejected run field without sending the draft or showing the bad value', async () => {
  const { runtime } = testRuntime();
  const fetch = vi.fn<typeof globalThis.fetch>();
  const api = createHttpStudioApi({ baseUrl: 'https://fixture.test', runtime, fetch, observer: { observe() {} } });
  const result = await api.start({ message: { id: 'msg', role: 'user', text: 'Keep this follow-up in the chat.' },
    conversationId: 'chat', frontendSessionId: 'session', frontendBindToken: 'fixture-token',
    screen: { page: 'unrecognized-private-value' as 'workspaces' }, signal: runtime.abort().signal });
  expect(result).toEqual({ ok: false, error: { code: 'invalid_input', retryable: false,
    message: 'Invalid chat request field (screen.page). Reload and try again.' } });
  expect(fetch).not.toHaveBeenCalled();
});

const lostReceiptOutcomes = ['accepted', 'missing', 'refused', 'malformed', 'interrupted', 'timeout'] as const;

function lostRunReceipt({ outcome, signal, onAbort }: { outcome: typeof lostReceiptOutcomes[number]; signal?: AbortSignal | null; onAbort(): void }): Response | Promise<Response> {
  switch (outcome) {
    case 'timeout': return new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener('abort', () => {
        onAbort();
        reject(new DOMException('Request aborted', 'AbortError'));
      }, { once: true });
    });
    case 'refused': return Response.json({ ok: false, error: { code: 'limit_exceeded', message: 'Request body exceeds route limit', retryable: false } }, { status: 413 });
    case 'malformed': return Response.json({ ok: true, value: { status: 'pending' } });
    case 'interrupted': return new Response(new ReadableStream({ start(controller) { controller.error(new Error('Lost acknowledgement')); } }), { status: 202 });
    default: return Response.json({ ok: false, error: { code: 'unavailable', message: 'Receipt unavailable', retryable: true } }, { status: 503 });
  }
}

it.each(lostReceiptOutcomes)(
  'reconciles a lost run receipt by original message ID before any resubmission (%s)', async outcome => {
    const host = testStudio(), user = userEvent.setup();
    const chat = { conversationId: 'saved', title: 'Recovered chat', createdAt: 1000, updatedAt: 1000 };
    const draft = 'Please review this campaign.';
    const requests: string[] = [];
    let correlationId: string | null = null;
    let historyReads = 0;
    let postAborted = false;
    const api = createHttpStudioApi({ baseUrl: 'https://fixture.test', runtime: host.props.runtime, observer: { observe() {} },
      async fetch(url, init) {
        const path = new URL(String(url)).pathname;
        requests.push(init?.method + ' ' + path);
        switch (path) {
          case '/api/runs':
            correlationId = new Headers(init?.headers).get('x-correlation-id');
            return lostRunReceipt({ outcome, signal: init?.signal, onAbort() { postAborted = true; } });
          case '/api/conversations':
            return Response.json({ ok: true, value: { items: [chat], cursor: null } });
          case '/api/conversations/saved': {
            const decoy = { id: 'om-chat-send-other:other-run', role: 'user', text: draft };
            historyReads++;
            const messages = outcome === 'missing' || (outcome === 'timeout' && historyReads === 1)
              ? [decoy] : [decoy, { ...decoy, id: correlationId + ':original-run' }];
            return Response.json({ ok: true, value: { conversation: chat, messages, cursor: null } });
          }
          case '/api/runs/original-run/events':
            return Response.json({ ok: true, value: { runId: 'original-run', status: 'completed', events: [
              { protocolVersion: 1, eventId: 'reply', runId: 'original-run', sequence: 1, correlationId: 'reply', traceId: 'reply', kind: 'delta', payload: { text: 'Reply from the original run.' } },
              { protocolVersion: 1, eventId: 'end', runId: 'original-run', sequence: 2, correlationId: 'reply', traceId: 'reply', kind: 'ended', payload: {} },
            ] } });
          default: throw new Error('Unexpected chat request');
        }
      },
    });
    Object.assign(host.props.api, { start: api.start, conversations: api.conversations, conversation: api.conversation, events: api.events });
    try {
      render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
      await user.type(screen.getByRole('textbox'), draft);
      await user.click(screen.getByRole('button', { name: 'Send' }));
      if (outcome === 'timeout') {
        await waitFor(() => expect(requests).toEqual(['POST /api/runs']));
        await act(async () => { host.timer.advance({ ms: 15000 }); });
        expect(postAborted).toBe(true);
        expect(await screen.findByText(/Still starting/)).toBeDefined();
        expect(screen.getByText(draft, { selector: '.jini-message-content' })).toBeDefined();
        expect(screen.queryByText(/Hello! Ask me/)).toBeNull();
        await act(async () => { host.timer.advance({ ms: 3000 }); });
      }
      if (outcome === 'refused') {
        expect(await screen.findByRole('button', { name: 'Retry' })).toBeDefined();
        expect(screen.getByText(/Not sent: Request body exceeds route limit/)).toBeDefined();
        expect(requests).toEqual(['POST /api/runs']);
      } else {
        await waitFor(() => expect(requests.slice(0, 3)).toEqual(['POST /api/runs', 'GET /api/conversations', 'GET /api/conversations/saved']));
        expect(correlationId).toMatch(/^om-chat-send-test-\d+$/);
        if (outcome === 'missing') {
          await act(async () => { host.timer.advance({ ms: 45000 }); });
          expect(await screen.findByText(draft, { selector: '.jini-message-content' })).toBeDefined();
          expect(screen.queryByText(/Hello! Ask me/)).toBeNull();
          expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
          expect(await screen.findByText(/We couldn't confirm your message\. Check saved chat before sending again\./)).toBeDefined();
          expect(requests).toHaveLength(3);
        } else {
          expect(await screen.findByText('Reply from the original run.')).toBeDefined();
          expect(requests).toContain('GET /api/runs/original-run/events');
          expect(host.props.session.getSnapshot().conversationId).toBe('saved');
        }
      }
      expect(requests.filter(request => request === 'POST /api/runs')).toHaveLength(1);
    } finally { host.dispose(); }
  },
);

it('keeps a timed-out turn visible and reattaches the original run beyond the first history page', async () => {
  const host = testStudio();
  const user = userEvent.setup();
  const chat = { conversationId: 'saved', title: 'Recovered chat', createdAt: 1000, updatedAt: 1000 };
  const otherChats = Array.from({ length: 25 }, (_, index) => ({ ...chat, conversationId: 'other-' + index }));
  const history = Promise.withResolvers<void>();
  const draft = 'Review this campaign.';
  const posts: (string | null)[] = [];
  const api = createHttpStudioApi({ baseUrl: 'https://fixture.test', runtime: host.props.runtime, observer: { observe() {} },
    async fetch(input, init) {
      const { pathname, searchParams } = new URL(String(input));
      switch (pathname) {
        case '/api/runs':
          posts.push(new Headers(init?.headers).get('x-correlation-id'));
          return lostRunReceipt({ outcome: 'timeout', signal: init?.signal, onAbort() {} });
        case '/api/conversations':
          return Response.json({ ok: true, value: searchParams.get('cursor') === 'next-page'
            ? { items: [chat], cursor: null } : { items: otherChats, cursor: 'next-page' } });
        case '/api/conversations/saved':
          await history.promise;
          return Response.json({ ok: true, value: { conversation: chat, cursor: null,
            messages: [{ id: posts[0] + ':original-run', role: 'user', text: draft }] } });
        case '/api/runs/original-run/events':
          return Response.json({ ok: true, value: { runId: 'original-run', status: 'completed', events: [
            { protocolVersion: 1, eventId: 'reply', runId: 'original-run', sequence: 1, correlationId: 'reply', traceId: 'reply', kind: 'delta', payload: { text: 'Reply from the recovered run.' } },
            { protocolVersion: 1, eventId: 'end', runId: 'original-run', sequence: 2, correlationId: 'reply', traceId: 'reply', kind: 'ended', payload: {} },
          ] } });
        default:
          return Response.json({ ok: true, value: { conversation: otherChats.find(row => '/api/conversations/' + row.conversationId === pathname), cursor: null,
            messages: [{ id: 'om-chat-send-other:other-run', role: 'user', text: draft }] } });
      }
    },
  });
  Object.assign(host.props.api, { start: api.start, conversations: api.conversations, conversation: api.conversation, events: api.events });
  try {
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    await user.type(screen.getByRole('textbox'), draft);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    await act(async () => { host.timer.advance({ ms: 15000 }); });
    expect(await screen.findByText(/Still starting/)).toBeDefined();
    expect(screen.getByText(draft, { selector: '.jini-message-content' })).toBeDefined();
    expect(screen.queryByText(/Hello! Ask me/)).toBeNull();
    history.resolve();
    expect(await screen.findByText('Reply from the recovered run.')).toBeDefined();
    expect(host.props.session.getSnapshot().conversationId).toBe('saved');
    expect(posts).toEqual([expect.stringMatching(/^om-chat-send-test-\d+$/)]);
  } finally { history.resolve(); host.dispose(); }
});

it('loads the chosen server conversation into Jini and uses server model choices with the existing settings write', async () => {
  const host = testStudio(), writes: unknown[] = [];
  let settings: AssistantSettings = { mode: 'sandbox', provider: 'acme-models', model: 'fixture-model', connectionId: 'connection' };
  const models = [{ id: 'fixture-model', label: 'Fixture model from server' }, { id: 'second-model', label: 'Second fixture model' }];
  const runtimes = [{ id: 'acme-models', name: 'Acme models', available: true, authStatus: 'ok' as const, models, reasoningOptions: [] }];
  host.props.api.settings = async () => ({ ok: true, value: { settings, models, runtimes, ready: true, status: 'ready' } });
  host.props.api.setSettings = async input => { settings = input.settings; writes.push(settings); return { ok: true, value: { settings, models, runtimes, ready: true, status: 'ready' } }; };
  host.props.api.conversations = async () => ({ ok: true, value: { items: [{ conversationId: 'saved', title: 'Saved chat', createdAt: 1000, updatedAt: 1000 }, { conversationId: 'second', title: 'Second chat', createdAt: 1000, updatedAt: 1000 }], cursor: null } });
  host.props.api.conversation = async input => ({ ok: true, value: { conversation: { conversationId: input.conversationId, title: input.conversationId === 'saved' ? 'Saved chat' : 'Second chat', createdAt: 1000, updatedAt: 1000 }, messages: [{ id: input.conversationId + '-reply', role: 'assistant', text: input.conversationId === 'saved' ? 'Saved answer from the server' : 'Second answer from the server' }], cursor: null } });
  try {
    render(createElement(Shell, host.props));
    await screen.findByRole('heading', { name: 'What do you want to do?', level: 2 });
    await act(() => host.props.session.refresh());
    fireEvent.click(screen.getByRole('button', { name: 'Open assistant' }));
    const dock = within(screen.getByRole('complementary', { name: 'Assistant' }));
    for (const [id, answer, previous] of [
      ['saved', 'Saved answer from the server', 'Second answer from the server'],
      ['second', 'Second answer from the server', 'Saved answer from the server'],
      ['saved', 'Saved answer from the server', 'Second answer from the server'],
    ]) {
      fireEvent.click(dock.getByRole('button', { name: 'Chat history' }));
      fireEvent.click(screen.getByTestId('conversation-select-' + id));
      expect(await dock.findByText(answer)).toBeDefined();
      expect(dock.queryByText(previous)).toBeNull();
    }
    const hook = renderHook(() => useOMChatPane({ ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    expect(hook.result.current.pane.byokRuntime?.models).toContainEqual({ id: 'acme-models / fixture-model', label: 'Acme models · Fixture model from server', provider: 'acme-models', model: 'fixture-model' });
    await waitFor(() => expect(hook.result.current.pane.selection).toMatchObject({ agentId: 'om-runtime:acme-models', model: 'fixture-model' }));
    await act(async () => { hook.result.current.pane.onSelectionChange?.({ agentId: 'om-runtime:acme-models', model: 'second-model' }); });
    expect(writes).toEqual([
      { mode: 'model', provider: 'acme-models', model: 'fixture-model', connectionId: 'connection' },
      { mode: 'model', provider: 'acme-models', model: 'second-model', connectionId: 'connection' },
    ]);
    expect(hook.result.current.pane.selection).toMatchObject({ agentId: 'om-runtime:acme-models', model: 'second-model' });
    await act(async () => { hook.result.current.pane.onSelectionChange?.({ agentId: 'om-runtime:acme-models', model: 'unadvertised-model' }); });
    expect(writes).toHaveLength(2); hook.unmount();
  } finally { host.dispose(); }
});
it('explains an empty turn and resends it on another runtime', async () => {
  const host = testStudio(), writes: AssistantSettings[] = [], starts: string[] = [];
  let settings: AssistantSettings = { mode: 'cli', provider: 'first', runtimeId: 'first', model: 'standard', connectionId: null };
  const runtimes = [
    { id: 'cli:first', runtimeId: 'first', provider: 'first', name: 'First CLI', mode: 'cli' as const, available: true, authStatus: 'ok' as const, models: [{ id: 'standard', label: 'Standard', reasoning: [] }], reasoningOptions: [] },
    { id: 'second', name: 'Second API', mode: 'model' as const, available: true, authStatus: 'ok' as const, models: [{ id: 'remote', label: 'Remote', reasoning: [] }], reasoningOptions: [] },
  ];
  const status = () => ({ settings, runtimes, ready: true, status: 'ready' as const });
  host.props.api.settings = async () => ({ ok: true, value: status() });
  host.props.api.setSettings = async input => { settings = input.settings; writes.push(settings); return { ok: true, value: status() }; };
  let runs = 0;
  host.props.api.start = async input => { runs += 1; starts.push(input.message.text); return { ok: true, value: { runId: 'run-' + runs, status: 'pending', expiresAt: 61000, mode: 'cli' } }; };
  host.props.api.events = async function* (input) {
    if (input.runId === 'run-1') { yield { ok: true, value: { protocolVersion: 1, eventId: 'end-1', runId: 'run-1', sequence: 1, correlationId: 'c', traceId: 't', kind: 'ended', payload: { type: 'status', text: 'done' } } }; return; }
    yield { ok: true, value: { protocolVersion: 1, eventId: 'delta-2', runId: 'run-2', sequence: 1, correlationId: 'c', traceId: 't', kind: 'delta', payload: { type: 'text_delta', text: 'Recovered reply.' } } };
    yield { ok: true, value: { protocolVersion: 1, eventId: 'end-2', runId: 'run-2', sequence: 2, correlationId: 'c', traceId: 't', kind: 'ended', payload: { type: 'status', text: 'done' } } };
  };
  const view = render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
  try {
    await act(async () => { await host.props.session.refresh(); });
    await act(async () => { await host.props.session.send({ text: 'Please retry this' }); });
    const notice = screen.getByText('First CLI finished without a reply.').closest('[role="alert"]')!;
    expect(within(notice as HTMLElement).getByRole('button', { name: 'Dismiss' })).toBeTruthy();
    fireEvent.click(within(notice as HTMLElement).getByRole('button', { name: 'Try again with another AI' }));
    await waitFor(() => expect(starts).toEqual(['Please retry this', 'Please retry this']));
    expect(writes).toEqual([{ mode: 'model', provider: 'second', model: 'remote', connectionId: null }]);
    await waitFor(() => expect(screen.queryByText('First CLI finished without a reply.')).toBeNull());
  } finally { view.unmount(); host.dispose(); }
});
it('makes the retained chat surface inert when the dock is closed', () => {
  const host = testStudio();
  const props = { ...host.props, sample: true, available: true, open: true, toggle() {} };
  const view = render(createElement(OMChatPane, props), { wrapper: TestChatProviders });
  try {
    view.rerender(createElement(OMChatPane, { ...props, open: false }));
    expect(view.container.querySelector('#om-chat[hidden]')).not.toBeNull();
    expect(view.container.querySelector('#om-chat')?.hasAttribute('inert')).toBe(true);
  } finally { view.unmount(); host.dispose(); }
});

it('owns renderer registrations per dock and unregisters them independently', () => {
  const first = testStudio(), second = testStudio();
  const one = renderHook(() => useOMChatPane({ ...first.props, sample: true, available: false, open: false, toggle() {} }), { wrapper: TestChatProviders });
  const two = renderHook(() => useOMChatPane({ ...second.props, sample: true, available: false, open: false, toggle() {} }), { wrapper: TestChatProviders });
  try {
    const firstRegistry = one.result.current.registry, secondRegistry = two.result.current.registry;
    expect(firstRegistry).not.toBe(secondRegistry); expect(firstRegistry.get({ name: 'om.approval' })).toBeDefined();
    expect(firstRegistry.slot({ name: 'om.approval', data: { id: 'first-card' } }))
      .toBe(firstRegistry.slot({ name: 'om.approval', data: { id: 'second-card' } }));
    one.unmount(); expect(firstRegistry.get({ name: 'om.approval' })).toBeUndefined();
    expect(secondRegistry.get({ name: 'om.approval' })).toBeDefined();
    two.unmount(); expect(secondRegistry.get({ name: 'a2ui' })).toBeUndefined();
  } finally { first.dispose(); second.dispose(); }
});

it.each(['Keep my unsent draft', 'fixture' + 'A'.repeat(60)])('retains only safe text across a lost composer mount: %s', draft => {
  const host = testStudio();
  const panel = document.createElement('aside');
  const textarea = document.createElement('textarea'); textarea.className = 'jini-composer-input'; panel.append(textarea);
  const panelRef = { current: panel }, toggle = vi.fn();
  const state = host.props.session.getSnapshot();
  const hook = renderHook(({ open }) => useDockDraft({ state, open, toggle, panelRef, available: true }), { initialProps: { open: true } });
  const insertText = vi.fn(); hook.result.current.handle.current = { insertText, addFolders() {}, stopRun() {} };
  try {
    textarea.value = draft;
    act(() => hook.result.current.toggle());
    hook.rerender({ open: false });
    const safe = !/\S{40}/.test(draft);
    expect(hook.result.current.text).toBe(safe ? draft : '');
    textarea.value = ''; hook.rerender({ open: true });
    expect(insertText.mock.calls).toEqual(safe ? [[draft]] : []);
    expect(JSON.stringify(localStorage)).not.toContain(draft);
    expect(JSON.stringify(sessionStorage)).not.toContain(draft);
    expect(toggle).toHaveBeenCalledTimes(1);
  } finally { hook.unmount(); host.dispose(); }
});

function draftTab() {
  const values = new Map<string, string>();
  const storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
  };
  return { storage, values };
}

it('keeps last-active conversations and unsent drafts independent across workspace restarts', async () => {
  const { storage } = draftTab();
  const a = testStudio(), b = testStudio();
  const workspaceA = { session: a.props.session, storage, workspace: 'workspace-a' };
  const workspaceB = { session: b.props.session, storage, workspace: 'workspace-b' };
  const select = ({ id }: { id: string }) => ({ ok: true as const, value: { conversation: { conversationId: id, title: id, createdAt: 1, updatedAt: 1 }, messages: [], cursor: null } });
  a.props.api.conversation = async ({ conversationId }) => select({ id: conversationId });
  b.props.api.conversation = a.props.api.conversation;
  const rememberA = rememberChatHistory(workspaceA), rememberB = rememberChatHistory(workspaceB);
  try {
    await a.props.session.selectConversation({ conversationId: 'first' });
    await b.props.session.selectConversation({ conversationId: 'second' });
    await restoreChatHistory(workspaceA);
    expect(a.props.session.getSnapshot().conversationId).toBe('first');
    await restoreChatHistory(workspaceB);
    expect(b.props.session.getSnapshot().conversationId).toBe('second');
    const setDraft = vi.fn();
    for (const [workspace, draft] of [['workspace-a', 'Draft A'], ['workspace-b', 'Draft B']]) {
      const input = { workspace, storage, conversationId: null, draft, setDraft };
      renderHook(() => useConversationDraft(input)).unmount();
    }
    const input = { workspace: 'workspace-a', storage, conversationId: null, draft: '', setDraft };
    renderHook(() => useConversationDraft(input)).unmount();
    expect(setDraft).toHaveBeenLastCalledWith('Draft A');
  } finally { rememberA(); rememberB(); a.dispose(); b.dispose(); }
});

it('keeps an unsent draft across a reload that reattaches before the chat ID is known', () => {
  const { storage, values } = draftTab(), setDraft = vi.fn();
  const useDraft = (props: { conversationId: string | null; draft: string }) =>
    useConversationDraft({ storage, ...props, setDraft });
  const before = renderHook(useDraft, { initialProps: { conversationId: null as string | null, draft: '' } });
  before.rerender({ conversationId: null, draft: 'Unsent follow-up in the original chat' });
  before.unmount();
  setDraft.mockClear();
  const after = renderHook(useDraft, { initialProps: { conversationId: null as string | null, draft: '' } });
  expect(setDraft).toHaveBeenCalledExactlyOnceWith('Unsent follow-up in the original chat');
  after.rerender({ conversationId: 'chat', draft: 'Unsent follow-up in the original chat' });
  after.unmount();
  setDraft.mockClear();
  const reattached = renderHook(useDraft, { initialProps: { conversationId: 'chat' as string | null, draft: '' } });
  expect(setDraft).toHaveBeenCalledExactlyOnceWith('Unsent follow-up in the original chat');
  reattached.unmount();
});

it('keeps one safe conversation draft per chat and never stores token-shaped text', () => {
  const { storage, values } = draftTab(), setDraft = vi.fn();
  const useDraft = (props: { conversationId: string | null; draft: string }) =>
    useConversationDraft({ storage, ...props, setDraft });
  const hook = renderHook(useDraft, { initialProps: { conversationId: 'first' as string | null, draft: '' } });
  hook.rerender({ conversationId: 'first', draft: 'Draft for first' });
  hook.rerender({ conversationId: 'second', draft: '' });
  hook.rerender({ conversationId: 'second', draft: 'Draft for second' });
  hook.rerender({ conversationId: 'first', draft: '' });
  expect(setDraft).toHaveBeenCalledExactlyOnceWith('Draft for first');
  const secret = 'fixture' + 'A'.repeat(60);
  hook.rerender({ conversationId: 'first', draft: secret });
  expect([...values.values()].join('')).not.toContain(secret);
});

it('offers Connect an account in the + menu, not the composer row, regardless of add-ons and attachment availability', async () => {
 const host = testStudio();
 try {
  host.props.api.attachments = undefined;
  const user = userEvent.setup(); render(createElement(Shell, host.props));
  await user.click(screen.getByRole('button', { name: 'Open assistant' }));
  await user.click(await screen.findByRole('button', { name: 'Add context' }));
  expect(screen.queryByRole('button', { name: 'Connect an account' })).toBeNull();
  await user.click(screen.getByRole('menuitem', { name: 'Connect an account' }));
  expect(currentRoute()).toBe('#/addons/agent-plugins');
  window.location.hash = '';
  const input = screen.getByRole('textbox');
  await user.type(input, '/connect');
  await user.click(await screen.findByRole('option', { name: /Connect an account/ }));
  expect(currentRoute()).toBe('#/addons/agent-plugins');
  await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(''));
 } finally { host.dispose(); }
});

it('offers ZIPs in the chat picker and stages a package as a file chip', async () => {
  const host = testStudio();
  const upload = vi.fn<NonNullable<typeof host.props.api.attachments>['upload']>(async ({ file }) => ({
    ok: true, value: { path: 'archive-ref', kind: 'file', name: file.name, size: file.size },
  }));
  host.props.api.attachments = { upload };
  const view = renderHook(() => useOMChatPane({ ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
  try {
    expect(view.result.current.pane.attachmentAccept).toContain('.zip');
    const file = new File([new Uint8Array(70000)], 'package.zip', { type: 'application/zip' });
    await act(async () => expect(await view.result.current.pane.uploadAttachments?.([file])).toEqual([
      { path: 'archive-ref', kind: 'file', name: 'package.zip', size: 70000 },
    ]));
    expect(upload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ file }));
  } finally { view.unmount(); }
});
