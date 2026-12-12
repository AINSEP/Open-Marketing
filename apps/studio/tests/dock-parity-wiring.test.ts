import { composerPrompt } from '../src/features/chat-run/model/composer-context.js';
/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { requestAssistantPrompt, resetAssistantPromptBus } from '@jini-ai/admin/shell/lib/assistant-prompt-bus';
import type { AddonSummary, ConversationSummary } from '@open-marketing/contracts';
import { Shell } from '../src/app/shell/Shell.js';
import { OMChatPane } from '../src/widgets/om-chat/index.js';
import { sampleRuntimes } from '../src/widgets/om-chat/runtime.rules.js';
import { createDockCleanupClient } from '../src/widgets/om-chat/dock-cleanup.js';
import { openChatSettings, renderWithStudioUi as render } from './support/render.js';
import { stubStudioDialogs, testStudio } from './support/studio.js';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  resetAssistantPromptBus();
});

function conversation({ id, at = 100 }: { id: string; at?: number }): ConversationSummary {
  return { conversationId: id, title: id, createdAt: at, updatedAt: at, messageCount: 2 };
}

function renderDock({ host, sample = true }: { host: ReturnType<typeof testStudio>; sample?: boolean }) {
  return render(createElement(OMChatPane, { ...host.props, sample, available: true, open: true, toggle() {}, storage: localStorage }));
}

it('keeps an age preview read-only and deletes only the reviewed old chat through the existing API', async () => {
  const host = testStudio(), dialogs = stubStudioDialogs();
  const older = conversation({ id: 'Old chat' });
  const now = 120 * 86_400_000;
  const recent = conversation({ id: 'Recent chat', at: now });
  host.timer.advance({ ms: now });
  host.props.api.conversations = async ({ cursor }) => ({ ok: true, value: cursor ? { items: [older], cursor: null } : { items: [recent], cursor: 'older' } });
  const remove = vi.fn<NonNullable<typeof host.props.api.deleteConversation>>(async () => ({ ok: true, value: { deleted: true } }));
  host.props.api.deleteConversation = remove;
  try {
    renderDock({ host });
    openChatSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Clean up chats' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show what would be deleted' }));
    await screen.findByText('Chats to delete · 1');
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete these chats' }));
    await waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith({ conversationId: older.conversationId }));
  } finally { cleanup(); dialogs(); host.dispose(); }
});

it('invalidates an age review when any previewed row changes before apply', async () => {
  let rows = [conversation({ id: 'a' }), conversation({ id: 'b' })];
  const remove = vi.fn<({ id }: { id: string }) => Promise<void>>(async () => {});
  const client = createDockCleanupClient({ now: () => 1000, nextId: () => 'preview', remove, read: async () => ({ rows, activeId: null }) });
  const preview = await client.preview({ before: 200 });
  rows = [rows[0], { ...rows[1], updatedAt: 201 }];
  await expect(client.apply({ previewToken: preview.previewToken })).rejects.toMatchObject({ code: 'PREVIEW_EXPIRED' });
  expect(remove).not.toHaveBeenCalled();
});

it('checks history rows and waits for confirmation before calling the existing deletion port', async () => {
  const host = testStudio(), dialogs = stubStudioDialogs();
  const rows = [conversation({ id: 'one' }), conversation({ id: 'two' })];
  host.props.api.conversations = async () => ({ ok: true, value: { items: rows, cursor: null } });
  const remove = vi.fn<NonNullable<typeof host.props.api.deleteConversation>>(async () => ({ ok: true, value: { deleted: true } }));
  host.props.api.deleteConversation = remove;
  try {
    await host.props.session.refreshHistory();
    renderDock({ host });
    openChatSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Clean up chats' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chat history' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select one' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select two' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected (2)' }));
    expect(remove).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog', { name: 'Delete selected (2)' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete selected (2)' }));
    await waitFor(() => expect(remove.mock.calls.flat()).toEqual([{ conversationId: 'one' }, { conversationId: 'two' }]));
  } finally { cleanup(); dialogs(); host.dispose(); }
});

it('archives two selected chats through the archive port', async () => {
  const host = testStudio(), dialogs = stubStudioDialogs();
  const moveConversation = vi.fn<NonNullable<typeof host.props.api.moveConversation>>(async () => ({ ok: true, value: { moved: true } }));
  host.props.api.conversations = async () => ({ ok: true, value: {
    items: [conversation({ id: 'one' }), conversation({ id: 'two' })], cursor: null,
  } });
  host.props.api.deleteConversation = vi.fn<NonNullable<typeof host.props.api.deleteConversation>>(async () => ({ ok: true, value: { deleted: true } }));
  host.props.api.moveConversation = moveConversation;
  try {
    await host.props.session.refreshHistory();
    renderDock({ host });
    openChatSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Clean up chats' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chat history' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select one' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select two' }));
    fireEvent.click(screen.getByRole('button', { name: 'Archive selected (2)' }));
    await waitFor(() => expect(moveConversation.mock.calls.flat()).toEqual([{ conversationId: 'one', move: 'archive' }, { conversationId: 'two', move: 'archive' }]));
    expect(host.props.api.deleteConversation).not.toHaveBeenCalled();
  } finally { cleanup(); dialogs(); host.dispose(); }
});

it('uses the Jini skill confirmation to stage and install via the existing add-on operation', async () => {
  const host = testStudio();
  host.props.api.settings = async () => ({ ok: true, value: {
    settings: { mode: 'model', provider: 'sample-provider-a', model: 'sample-large', connectionId: 'sample-key' },
    models: sampleRuntimes[0].models, runtimes: [...sampleRuntimes], ready: true, status: 'ready',
  } });
  const start = vi.spyOn(host.props.api, 'start');
  const addon: AddonSummary = { kind: 'skill', id: 'fixture-skill', name: 'Fixture skill', description: 'Test skill', version: '1', revision: '1', enabled: true };
  const stage = vi.fn<NonNullable<NonNullable<typeof host.props.api.attachments>['uploadFolder']>>(async () => ({ ok: true, value: { id: 'file-id', name: 'SKILL.md' } }));
  const tool = vi.fn<NonNullable<typeof host.props.api.tool>>(async () => ({ ok: true, value: { status: 'completed', output: addon } }));
  const list = vi.fn<NonNullable<typeof host.props.api.addons>['list']>(async () => ({ ok: true, value: { items: tool.mock.calls.length ? [addon] : [], cursor: null } }));
  host.props.api.attachments!.uploadFolder = stage;
  host.props.api.tool = tool;
  host.props.api.addons!.list = list;
  const file = new File(['skill'], 'SKILL.md', { type: 'text/markdown' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode('skill').buffer });
  try {
    await host.props.session.refresh();
    renderDock({ host, sample: false });
    fireEvent.drop(screen.getByTestId('chat-pane-file-drop-target'), { dataTransfer: { files: [file], types: ['Files'], items: [{ kind: 'file', type: file.type, getAsFile: () => file }] } });
    const dialog = await screen.findByRole('dialog', { name: 'Install skill' });
    expect(tool).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm install' }));
    await waitFor(() => expect(tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({
      name: 'addons_install', input: { kind: 'skill', upload: { kind: 'attachmentRef', ref: { id: 'file-id', name: 'SKILL.md' } } },
    }) })));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(stage).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Fixture skill/ }));
    expect(screen.getByPlaceholderText('Ask the assistant to do something…')).toHaveProperty('value', '');
    fireEvent.click(await screen.findByRole('button', { name: 'Send selected skills' }));
    await waitFor(() => expect(start).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.objectContaining({ text: expect.stringContaining('enabled skill with ID fixture-skill') }),
    })));
  } finally { cleanup(); host.dispose(); }
});

it('offers the Jini native folder button and stages a folder without editing the message', async () => {
  const host = testStudio();
  const pickFolder = vi.fn(async () => '/fixtures/assets');
  vi.stubGlobal('omDesktopFolders', { pickFolder, getPathForFile: () => '' });
  try {
    renderDock({ host });
    fireEvent.click(await screen.findByRole('button', { name: 'Choose a folder' }));
    await screen.findByText('Folder added to the message: /fixtures/assets.');
    expect(pickFolder).toHaveBeenCalledOnce();
    expect(screen.getByPlaceholderText('Ask the assistant to do something…')).toHaveProperty('value', '');
  } finally { cleanup(); host.dispose(); }
});

it('stages the selected browser folder by name through the same control', async () => {
  const host = testStudio();
  const pick = vi.fn(async () => ({ name: 'Campaign photos' }));
  vi.stubGlobal('showDirectoryPicker', pick);
  try {
    renderDock({ host });
    fireEvent.click(await screen.findByRole('button', { name: 'Choose a folder' }));
    await screen.findByText('Folder added to the message: Campaign photos.');
    expect(pick).toHaveBeenCalledExactlyOnceWith({ mode: 'read' });
    expect(screen.getByRole('button', { name: 'Remove folder: Campaign photos' })).toBeDefined();
  } finally { cleanup(); host.dispose(); }
});

it('rejects a folder beyond the ten-reference cap and still sends the admitted folders', async () => {
  const host = testStudio();
  const pickFolder = vi.fn<() => Promise<string>>();
  for (let number = 1; number <= 11; number++) pickFolder.mockResolvedValueOnce('/fixtures/assets-' + number);
  vi.stubGlobal('omDesktopFolders', { pickFolder, getPathForFile: () => '' });
  const start = vi.spyOn(host.props.api, 'start');
  try {
    renderDock({ host });
    const button = await screen.findByRole('button', { name: 'Choose a folder' });
    for (let number = 1; number <= 10; number++) {
      fireEvent.click(button);
      await screen.findByText('Folder added to the message: /fixtures/assets-' + number + '.');
    }
    fireEvent.click(button);
    await screen.findByText('You can attach up to 10 folder references to a message.');
    expect(screen.queryByText('Folder added to the message: /fixtures/assets-11.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Folders (10)' })).toBeDefined();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Use these folders.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(screen.queryByText(/Not sent/)?.textContent).toBeUndefined();
      expect(start).toHaveBeenCalledWith(expect.objectContaining({
        message: expect.objectContaining({ text: expect.stringContaining('/fixtures/assets-10') }),
      }));
    });
    expect(start.mock.calls[0]?.[0].message.text).not.toContain('/fixtures/assets-11');
  } finally { cleanup(); host.dispose(); }
});

it('selects and restores reply length from the Jini settings menu', () => {
  const host = testStudio();
  try {
    const view = renderDock({ host });
    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
    expect(screen.getByRole('menuitemradio', { name: 'Normal' })).toHaveProperty('checked', true);
    expect(screen.getByRole('menuitemradio', { name: 'Collapsed' })).toHaveProperty('checked', true);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Short' }));
    view.unmount();
    renderDock({ host });
    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
    expect(screen.getByRole('menuitemradio', { name: 'Short' })).toHaveProperty('checked', true);
  } finally { cleanup(); host.dispose(); }
});

it('opens the Studio dock on a prompt bus request and leaves a draft unsent', async () => {
  const host = testStudio();
  const start = vi.spyOn(host.props.api, 'start');
  try {
    render(createElement(Shell, host.props));
    act(() => requestAssistantPrompt({ text: 'Summarize this workspace.' }));
    await waitFor(() => expect(screen.getByPlaceholderText('Ask the assistant to do something…')).toHaveProperty('value', 'Summarize this workspace.'));
    expect(start).not.toHaveBeenCalled();
  } finally { cleanup(); host.dispose(); }
});

it('does not add an Open Marketing reply-length instruction to the Jini prompt', () => {
  expect(composerPrompt({ text: 'Show my results.', context: { replyLength: 'short' } })).toBe('Show my results.');
});
