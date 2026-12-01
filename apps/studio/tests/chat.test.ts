/** @vitest-environment jsdom */
import { afterEach, it, expect, vi } from "vitest";
import { createElement } from "react";
import { render, renderHook, screen, cleanup, act, fireEvent, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { Shell } from "../src/app/shell/Shell.js";
import { useOMChatPane } from "../src/widgets/om-chat/OMChatPane.hooks.js";
import { useDockDraft } from '../src/widgets/om-chat/dock-draft.hooks.js';
import { testStudio } from "./support/studio.js";
import { createHttpStudioApi } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

afterEach(() => { cleanup(); localStorage.clear(); });
it("a sample chat requests native navigation and acknowledges only the rendered canvas", async () => {
  const host = testStudio();
  try {
    const user = userEvent.setup(); render(createElement(Shell, host.props));
    await screen.findByRole("heading", { name: "Workspace overview", level: 2 });
    await user.click(screen.getByRole("button", { name: "Assistant" }));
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
    const user = userEvent.setup(); render(createElement(Shell, host.props));
    await screen.findByRole('heading', { name: 'Workspace overview', level: 2 });
    await user.click(screen.getByRole('button', { name: 'Assistant' }));
    await user.click(screen.getByRole('button', { name: 'Choose AI runtime' }));
    await user.click(screen.getByRole('radio', { name: /Sample provider A/ }));
    await user.type(screen.getByPlaceholderText('Ask the assistant to do something…'), 'Keep this draft');
    await user.click(screen.getByRole('button', { name: 'Close assistant' }));
    await user.click(screen.getByRole('button', { name: 'Assistant' }));
    expect(screen.getByDisplayValue('Keep this draft')).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Chat history' }));
    await user.click(screen.getByRole('button', { name: 'New' }));
    expect(screen.queryByDisplayValue('Keep this draft')).toBeNull();
    expect(host.props.session.getSnapshot().conversationId).toBeNull();
    expect(await screen.findByRole('button', { name: 'Reasoning: Default' })).toBeDefined();
    expect(await screen.findByRole('button', { name: 'Model: Sample Large' })).toBeDefined();
    expect(screen.queryByText(/coming soon/i)).toBeNull();
  } finally { host.dispose(); }
});

it('Escape closes history and keeps the assistant open', async () => {
  const host = testStudio();
  try {
    const user = userEvent.setup(); render(createElement(Shell, host.props));
    await user.click(await screen.findByRole('button', { name: 'Assistant' }));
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
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Assistant' }));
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

it('loads the chosen server conversation into Jini and uses server model choices with the existing settings write', async () => {
  const host = testStudio(), writes: unknown[] = [];
  const settings = { mode: 'sandbox' as 'sandbox' | 'model', provider: 'acme-models', model: 'fixture-model', connectionId: 'connection' };
  const models = [{ id: 'fixture-model', label: 'Fixture model from server' }];
  const runtimes = [{ id: 'acme-models', name: 'Acme models', available: true, authStatus: 'ok' as const, models, reasoningOptions: [] }];
  host.props.api.settings = async () => ({ ok: true, value: { settings, models, runtimes, ready: true, status: 'ready' } });
  host.props.api.setSettings = async input => { writes.push(input.settings); return { ok: true, value: { settings: input.settings, models, runtimes, ready: true, status: 'ready' } }; };
  host.props.api.conversations = async () => ({ ok: true, value: { items: [{ conversationId: 'saved', title: 'Saved chat', createdAt: 1000, updatedAt: 1000 }, { conversationId: 'second', title: 'Second chat', createdAt: 1000, updatedAt: 1000 }], cursor: null } });
  host.props.api.conversation = async input => ({ ok: true, value: { conversation: { conversationId: input.conversationId, title: input.conversationId === 'saved' ? 'Saved chat' : 'Second chat', createdAt: 1000, updatedAt: 1000 }, messages: [{ id: input.conversationId + '-reply', role: 'assistant', text: input.conversationId === 'saved' ? 'Saved answer from the server' : 'Second answer from the server' }], cursor: null } });
  try {
    const user = userEvent.setup(); render(createElement(Shell, host.props));
    await screen.findByRole('heading', { name: 'Workspace overview', level: 2 });
    await act(() => host.props.session.refresh());
    await user.click(screen.getByRole('button', { name: 'Assistant' }));
    await user.click(screen.getByRole('button', { name: 'Chat history' }));
    await user.click(screen.getByTestId('conversation-select-saved'));
    expect(await screen.findByText('Saved answer from the server')).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Chat history' }));
    await user.click(screen.getByTestId('conversation-select-second'));
    expect(await screen.findByText('Second answer from the server')).toBeDefined();
    expect(screen.queryByText('Saved answer from the server')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Chat history' }));
    await user.click(screen.getByTestId('conversation-select-saved'));
    expect(await screen.findByText('Saved answer from the server')).toBeDefined();
    expect(screen.queryByText('Second answer from the server')).toBeNull();
    const hook = renderHook(() => useOMChatPane({ ...host.props, sample: false, available: true, open: true, toggle() {} }));
    expect(hook.result.current.pane.byokRuntime?.models).toContainEqual({ id: 'acme-models / fixture-model', label: 'Acme models · Fixture model from server', provider: 'acme-models', model: 'fixture-model' });
    await act(async () => { hook.result.current.pane.onSelectionChange?.({ agentId: 'om-runtime:acme-models', model: 'fixture-model' }); });
    expect(writes).toEqual([{ mode: 'model', provider: 'acme-models', model: 'fixture-model', connectionId: 'connection' }]);
    expect(hook.result.current.pane.selection?.agentId).toBe('om-runtime:acme-models');
    await act(async () => { hook.result.current.pane.onSelectionChange?.({ agentId: 'om-runtime:acme-models', model: 'unadvertised-model' }); });
    expect(writes).toHaveLength(1); hook.unmount();
  } finally { host.dispose(); }
});
it('owns renderer registrations per dock and unregisters them independently', () => {
  const first = testStudio(), second = testStudio();
  const one = renderHook(() => useOMChatPane({ ...first.props, sample: true, available: false, open: false, toggle() {} }));
  const two = renderHook(() => useOMChatPane({ ...second.props, sample: true, available: false, open: false, toggle() {} }));
  try {
    const firstRegistry = one.result.current.registry, secondRegistry = two.result.current.registry;
    expect(firstRegistry).not.toBe(secondRegistry); expect(firstRegistry.get({ name: 'om.approval' })).toBeDefined();
    one.unmount(); expect(firstRegistry.get({ name: 'om.approval' })).toBeUndefined();
    expect(secondRegistry.get({ name: 'om.approval' })).toBeDefined();
    two.unmount(); expect(secondRegistry.get({ name: 'om.surface' })).toBeUndefined();
  } finally { first.dispose(); second.dispose(); }
});

it.each(['Keep my unsent draft', 'fixture' + 'A'.repeat(60)])('retains only safe text across a lost composer mount: %s', draft => {
  const host = testStudio();
  const panel = document.createElement('aside');
  const textarea = document.createElement('textarea'); textarea.className = 'jini-composer-input'; panel.append(textarea);
  const panelRef = { current: panel }, toggle = vi.fn();
  const state = host.props.session.getSnapshot();
  const hook = renderHook(({ open }) => useDockDraft({ state, open, toggle, panelRef }), { initialProps: { open: true } });
  const insertText = vi.fn(); hook.result.current.handle.current = { insertText, addFolders() {} };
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

it('offers Connect an account in the + menu, not the composer row, regardless of add-ons and attachment availability', async () => {
 const host = testStudio();
 try {
  host.props.api.attachments = undefined;
  const user = userEvent.setup(); render(createElement(Shell, host.props));
  await user.click(screen.getByRole('button', { name: 'Assistant' }));
  await user.click(await screen.findByRole('button', { name: 'Add context' }));
  expect(screen.queryByRole('button', { name: 'Connect an account' })).toBeNull();
  await user.click(screen.getByRole('menuitem', { name: 'Connect an account' }));
  expect(window.location.hash).toBe('#/addons/agent-plugins');
  window.location.hash = '';
  const input = screen.getByRole('textbox');
  await user.type(input, '/connect');
  await user.click(await screen.findByRole('option', { name: /Connect an account/ }));
  expect(window.location.hash).toBe('#/addons/agent-plugins');
  await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(''));
 } finally { host.dispose(); }
});
