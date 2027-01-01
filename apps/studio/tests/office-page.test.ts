/** @vitest-environment jsdom */
import { useT } from '@jini-ai/ui';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { OfficePage as OfficePageData, OfficeReply, Outcome } from '@open-marketing/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { browserRoutes } from '../src/composition/adapters/browser.js';
import { createNavigationController } from '../src/features/navigate/index.js';
import { SOON_TARGETS } from '../src/shared/navigation/index.js';
import { OfficePage, createBrowserOfficeHost, useOfficeSaveNotice } from '../src/pages/office/index.js';
import type { StudioOfficeHost } from '../src/pages/office/index.js';
import { deckDeletion, deckWrites, officeInvoke, officeRoute, saveFailureText } from '../src/pages/office/model/office.js';
import { createSampleStudioApi, createStudioToolOperations, type StudioApiPort } from '../src/shared/api/index.js';
import { currentRoute, installCleanRoutes } from '../src/shared/ui/route-location.js';
import { settledWrites } from '../src/shared/api/plugin-page.js';
import type { PluginPageChat } from '../src/shared/api/plugin-page.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testRuntime } from './support/runtime.js';
import { installedOfficePage, officeAssets as assets } from './support/office-page.js';
import { testStudio, TestStudioUi } from './support/studio.js';

afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

const page: OfficePageData = await installedOfficePage();

it('opens Slides as a real page, not a Soon placeholder, and sends the owner to Agent Plugins when it is off', async () => {
  expect(SOON_TARGETS.has('/slides')).toBe(false);
  const host = testStudio({ hashRoutes: true });
  vi.spyOn(host.props.api.addons!, 'list').mockResolvedValue({ ok: true, value: { cursor: null, items: [
    { kind: 'agent-plugin', id: 'office', name: 'Office', enabled: false, description: '', version: '1', revision: '1' },
  ] } });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    await user.click(await screen.findByRole('link', { name: 'Slides' }));
    expect(currentRoute()).toBe('#/slides');
    const main = screen.getByRole('main', { name: 'Workspace canvas' });
    const note = await within(main).findByRole('note');
    expect(note.textContent).toContain('Turn on the Office agent plugin to make slide decks here.');
    expect(within(note).getByRole('link', { name: 'Open Agent Plugins' }).getAttribute('href')).toBe('#/addons/agent-plugins');
    expect(main.querySelector('[data-planned-sketch]')).toBeNull();
  } finally { host.dispose(); }
});

it('reads the open deck and the presenter windows from the address', () => {
  expect(officeRoute({ hash: '#/slides' })).toEqual({ piece: 'slides', view: 'list' });
  expect(officeRoute({ hash: '#/slides/q3-report' })).toEqual({ piece: 'slides', view: 'editor', params: { ref: 'q3-report' } });
  expect(officeRoute({ hash: '#/slides/q3-report/present/audience/s2' })).toEqual({ piece: 'slides', view: 'audience', params: { ref: 'q3-report', slideId: 's2' } });
  expect(officeRoute({ hash: '#/slides/q3-report/present/other/s2' })).toEqual({ piece: 'slides', view: 'editor', params: { ref: 'q3-report' } });
  expect(officeRoute({ hash: '#campaigns' })).toEqual({ piece: 'slides', view: 'list' });
});

/** One page load: the clean-path rewrite and the navigation controller main.ts starts, on the real history. */
function loadStudio() {
  const uninstall = installCleanRoutes();
  const { runtime } = testRuntime();
  const navigation = createNavigationController({ browser: browserRoutes({ host: window }), timers: runtime.timers, timeoutMs: 5000 });
  return { navigation, close: () => { navigation.dispose(); uninstall(); } };
}

it("keeps Jini's deck address through a reload, and Back returns to the page before it", async () => {
  window.history.pushState(null, '', '/chat');
  const first = loadStudio();
  expect(first.navigation.getSnapshot()).toBe('/chat');
  window.location.hash = '#/slides/q3-report';
  await waitFor(() => expect(first.navigation.getSnapshot()).toBe('/slides'));
  expect(currentRoute()).toBe('#/slides/q3-report');
  first.close();

  const reloaded = loadStudio();
  try {
    expect(reloaded.navigation.getSnapshot()).toBe('/slides');
    expect(officeRoute({ hash: currentRoute() })).toMatchObject({ view: 'editor', params: { ref: 'q3-report' } });
    window.history.back();
    await waitFor(() => expect(reloaded.navigation.getSnapshot()).toBe('/chat'));
    expect(window.location.hash).toBe('');
  } finally { reloaded.close(); }
});

it('goes from an open deck back to the gallery without leaving Slides', async () => {
  window.history.pushState(null, '', '/slides');
  const { navigation, close } = loadStudio();
  try {
    window.location.hash = '#/slides/q3-report';
    await waitFor(() => expect(currentRoute()).toBe('#/slides/q3-report'));
    window.history.back();
    await waitFor(() => expect(currentRoute()).toBe('#/slides'));
    expect(navigation.getSnapshot()).toBe('/slides');
    expect(officeRoute({ hash: currentRoute() }).view).toBe('list');
  } finally { close(); }
});

it('hands Jini plain values, picture bytes and named files, and throws the server message', async () => {
  const signal = new AbortController().signal;
  const officeCommand = vi.fn(async ({ name }: { name: string }): Promise<Outcome<OfficeReply>> => {
    if (name === 'deck.list') return { ok: true, value: { kind: 'value', value: { decks: [] } } };
    if (name === 'deck.image') return { ok: true, value: { kind: 'bytes', base64: btoa('\u0001\u00ff') } };
    if (name === 'deck.export') return { ok: true, value: { kind: 'bytes', base64: btoa('%PDF'), name: 'Q3.pdf' } };
    return { ok: false, error: { code: 'conflict', message: 'The deck changed. Reload it.', retryable: false } };
  });
  const { runtime } = testRuntime();
  const invoke = officeInvoke({ api: createSampleStudioApi({ runtime }), runtime, officeCommand, signal });
  await expect(invoke('deck.list', undefined)).resolves.toEqual({ decks: [] });
  expect(officeCommand).toHaveBeenCalledWith({ name: 'deck.list', input: {}, signal });
  await expect(invoke('deck.image', { id: 'i' })).resolves.toEqual(Uint8Array.of(1, 255));
  await expect(invoke('deck.export', { id: 'd' })).resolves.toEqual({ name: 'Q3.pdf', bytes: Uint8Array.of(0x25, 0x50, 0x44, 0x46) });
  await expect(invoke('deck.get', { id: 'd' })).rejects.toThrow('The deck changed. Reload it.');
  officeCommand.mockClear();
  await expect(invoke('deck.save_markup', { id: 'd' })).rejects.toThrow('cannot send a marked-up slide to the assistant yet');
  await expect(invoke('deck.shuffle', {})).rejects.toThrow('no slide command named deck.shuffle');
  expect(officeCommand).not.toHaveBeenCalled();
});

it('runs a page edit through the assistant tool, then hands Jini the whole deck', async () => {
  const { runtime } = testRuntime();
  const signal = new AbortController().signal;
  const toolOperations = createStudioToolOperations();
  const run = vi.spyOn(toolOperations, 'run').mockResolvedValueOnce({ ok: true, value: { id: 'd1', revision: 5, slides: [{ id: 's1', title: 'Leads', layout: 'html' }] } })
    .mockResolvedValueOnce({ ok: false, error: { code: 'conflict', message: 'This deck changed.', retryable: false } });
  const deck = { id: 'd1', revision: 5, slides: [{ id: 's1', content: { title: 'Leads', html: '<h1>Leads</h1>' } }] };
  const officeCommand = vi.fn(async (): Promise<Outcome<OfficeReply>> => ({ ok: true, value: { kind: 'value', value: deck } }));
  const invoke = officeInvoke({ api: { ...createSampleStudioApi({ runtime }), toolOperations }, runtime, officeCommand, signal });
  try {
    await expect(invoke('deck.update_slide', { id: 'd1', revision: 4, slideId: 's1', patch: { title: 'Leads', notes: undefined } })).resolves.toEqual(deck);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'om_deck_update_slide', input: { id: 'd1', revision: 4, slideId: 's1', patch: { title: 'Leads' } } }));
    expect(officeCommand).toHaveBeenCalledWith(expect.objectContaining({ name: 'deck.get', input: { id: 'd1' } }));
    await expect(invoke('deck.rename', { id: 'd1', revision: 4, title: 'Lost' })).rejects.toThrow('This deck changed.');
    await expect(invoke('deck.update_slide', { patch: { html: 'x'.repeat(70_000) } })).rejects.toThrow('This change cannot be saved: JSON exceeds 64 KiB');
    expect(run).toHaveBeenCalledTimes(2);
    expect(officeCommand).toHaveBeenCalledTimes(1);
  } finally { toolOperations.dispose(); }
});

it('reads version history and restores a version as the signed-in user, even after the page is left', async () => {
  const { runtime } = testRuntime();
  const page = new AbortController();
  const officeCommand = vi.fn(async (_input: { name: string; signal?: AbortSignal }): Promise<Outcome<OfficeReply>> => ({ ok: true, value: { kind: 'value', value: [] } }));
  const invoke = officeInvoke({ api: createSampleStudioApi({ runtime }), runtime, officeCommand, signal: page.signal });
  await expect(invoke('deck.history', { id: 'd1', revision: 4 })).resolves.toEqual([]);
  expect(officeCommand).toHaveBeenLastCalledWith({ name: 'deck.history', input: { id: 'd1', revision: 4 }, signal: page.signal });
  page.abort();
  await invoke('deck.restore', { id: 'd1', revision: 4, version: 0 });
  expect(officeCommand).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'deck.restore', input: { id: 'd1', revision: 4, version: 0 } }));
  expect(officeCommand.mock.lastCall![0].signal?.aborted).toBe(false);
});

it('finishes a deck edit after the owner leaves the page, but stops its reads', async () => {
  const { runtime } = testRuntime();
  const page = new AbortController();
  const toolOperations = createStudioToolOperations();
  const run = vi.spyOn(toolOperations, 'run').mockResolvedValue({ ok: true, value: { id: 'd1' } });
  const officeCommand = vi.fn(async (_input: { name: string; signal?: AbortSignal }): Promise<Outcome<OfficeReply>> => ({ ok: true, value: { kind: 'value', value: {} } }));
  const invoke = officeInvoke({ api: { ...createSampleStudioApi({ runtime }), toolOperations }, runtime, officeCommand, signal: page.signal });
  try {
    page.abort();
    await invoke('deck.rename', { id: 'd1', revision: 4, title: 'Spring' });
    await invoke('deck.list', {});
    expect(run.mock.lastCall?.[0].signal?.aborted).toBe(false);
    expect(officeCommand.mock.calls.map(([call]) => [call.name, call.signal?.aborted])).toEqual([['deck.get', false], ['deck.list', true]]);
  } finally { toolOperations.dispose(); }
});

it('says a timed-out save may be missing and a refused save was not kept', () => {
  const { current: t } = renderHook(() => useT(), { wrapper: TestStudioUi }).result;
  expect(saveFailureText({ t, failure: { code: 'conflict', message: 'This file changed.', title: 'Brief' } })).toBe('Brief: Your last changes were not saved. This file changed.');
  expect(saveFailureText({ t, failure: { code: 'OFFICE_SAVE_TIMEOUT', message: 'Late' } })).toBe('Saving took too long, so your last changes may be missing.');
});

it('keeps a failed save on screen after its page closes, until the owner dismisses it', async () => {
  const { result } = renderHook(() => useOfficeSaveNotice(), { wrapper: TestStudioUi });
  expect(result.current.notice).toBeNull();
  act(() => result.current.onSaveFailed({ code: 'conflict', message: 'This file changed.', title: 'Brief' }));
  expect(result.current.notice?.message).toBe('Brief: Your last changes were not saved. This file changed.');
  act(() => result.current.notice?.dismiss());
  expect(result.current.notice).toBeNull();
});

it('deletes a deck through the tool with the approval card and keeps its error text', async () => {
  const { runtime } = testRuntime();
  const toolOperations = createStudioToolOperations();
  const run = vi.spyOn(toolOperations, 'run').mockResolvedValueOnce({ ok: true, value: {} })
    .mockResolvedValueOnce({ ok: false, error: { code: 'forbidden', message: 'You kept the deck', retryable: false } });
  const remove = deckDeletion({ api: { ...createSampleStudioApi({ runtime }), toolOperations }, runtime, signal: new AbortController().signal });
  try {
    await remove({ deckId: 'd1', expectedRevision: 4 });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'om_deck_delete', input: { id: 'd1', revision: 4 } }));
    await expect(remove({ deckId: 'd1', expectedRevision: 4 })).rejects.toThrow('You kept the deck');
  } finally { toolOperations.dispose(); }
});

it('counts each completed deck write once and never a read, an export or an unfinished call', () => {
  const tools = [
    { operationId: 'a', name: 'mcp__om__om_deck_add_slide', status: 'completed' },
    { operationId: 'b', name: 'om_deck_list', status: 'completed' },
    { operationId: 'c', name: 'om_deck_export', status: 'completed' },
    { operationId: 'd', name: 'om_deck_update_slide', status: 'running' },
    { operationId: 'e', name: 'om_calendar_create_event', status: 'completed' },
  ];
  const first = settledWrites({ changes: deckWrites, tools, seen: new Set() });
  expect(first).toEqual({ seen: new Set(['a']), changed: true });
  expect(settledWrites({ changes: deckWrites, tools, seen: first.seen }).changed).toBe(false);
});

function fakeChat() {
  let tools: { operationId: string; name: string; status: string }[] = [{ operationId: 'old', name: 'om_deck_create', status: 'completed' }];
  const listeners = new Set<() => void>();
  const chat: PluginPageChat = { getSnapshot: () => ({ tools }), subscribe: ({ listener }) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
  return { chat, listeners, add(tool: { operationId: string; name: string }) { tools = [...tools, { ...tool, status: 'completed' }]; for (const listener of listeners) listener(); } };
}

interface MountOptions { initial: unknown; locale?: string; disabledPieces: string[]; loaders: { slides(): Promise<{ mount(context: Readonly<Record<string, unknown>>): Promise<unknown> }> } }
interface SlidesContext { deleteDeck: unknown; ui: { renderStructured: unknown; PageHeading: ComponentType<{ title: string; actions: ReactNode }> }; onChanged(required: { listener: () => void }): () => void; host: string }

/** Stands in for the plugin's two modules and records what the page gives them. */
function fakeOffice() {
  const destroy = vi.fn();
  const mountOffice = vi.fn((_target: { root: HTMLElement; invoke: unknown }, _options: MountOptions) => ({ ready: Promise.resolve(), destroy }));
  const mountSlides = vi.fn(async (_context: SlidesContext) => undefined);
  const removeStylesheet = vi.fn();
  const host: StudioOfficeHost = {
    render: ({ container, html }) => { container.innerHTML = html; return container.querySelector<HTMLElement>('section.jini-office') ?? undefined; },
    loadStylesheet: vi.fn(async () => removeStylesheet),
    importModule: vi.fn(async ({ path }: { path: string }) => path.endsWith('/office.js') ? { mountOffice } : { loadSlidesPage: async () => ({ mount: mountSlides }) }),
  };
  return { host, destroy, mountOffice, mountSlides, removeStylesheet };
}

function officeApi({ reply = { ok: true, value: page } }: { reply?: Outcome<OfficePageData> } = {}) {
  const { runtime } = testRuntime();
  const officeCommand = async (): Promise<Outcome<OfficeReply>> => ({ ok: true, value: { kind: 'value', value: {} } });
  return { runtime, api: { ...createSampleStudioApi({ runtime }), officePage: async () => reply, officeCommand } };
}

it('opens a PDF from the Library without unmounting its React root during the Studio commit', async () => {
  window.history.replaceState(null, '', '/pdf');
  const { runtime, api } = officeApi();
  const { chat } = fakeChat();
  const file = { id: 'fixture-pdf', name: 'Fixture.pdf', created: '2026-01-01T00:00:00.000Z' };
  const host: StudioOfficeHost = { ...fakeOffice().host, importModule: () => import('@jini-ai/agent-plugins/office/ui/office.mjs') };
  const officeCommand: NonNullable<StudioApiPort['officeCommand']> = async ({ name, signal }) => {
    if (name === 'office.library') return { ok: true, value: { kind: 'value', value: { items: [file], cursor: null } } };
    if (name === 'pdf.inspect') return { ok: true, value: { kind: 'value', value: { pageCount: 1 } } };
    // Leave decoding behind the viewer boundary. This test exercises the two real React roots.
    return new Promise(resolve => signal?.addEventListener('abort', () =>
      resolve({ ok: false, error: { code: 'cancelled', message: 'Fixture closed', retryable: false } }), { once: true }));
  };
  const errors = vi.spyOn(console, 'error');
  const view = render(createElement(OfficePage, { runtime, api: { ...api, officeCommand }, session: chat, host, piece: 'pdf' }));
  try {
    const link = await screen.findByRole('link', { name: file.name });
    await act(async () => { fireEvent.click(link); });
    const viewer = await waitFor(() => {
      const panel = view.container.querySelector<HTMLElement>('[data-piece="pdf"][data-view="viewer"]');
      expect(panel).not.toBeNull();
      return panel!;
    });
    expect(currentRoute()).toBe('#/pdf/' + file.id);
    expect(await within(viewer).findByRole('button', { name: 'Rename ' + file.name })).toBeTruthy();
    expect(errors.mock.calls.flat().filter(message => typeof message === 'string' && message.includes('Attempted to synchronously unmount a root'))).toEqual([]);
  } finally {
    await act(async () => { view.unmount(); });
    errors.mockRestore();
  }
});

it('mounts only Slides at the deck in the address, refreshes it on a chat write, and tears everything down on leave', async () => {
  window.history.replaceState(null, '', '/slides#/slides/q3-report');
  const office = fakeOffice();
  const { chat, listeners, add } = fakeChat();
  const view = render(createElement(OfficePage, { ...officeApi(), session: chat, host: office.host }));
  await waitFor(() => expect(office.mountOffice).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  const [target, options] = office.mountOffice.mock.calls[0];
  expect(target.root.matches('section.jini-office')).toBe(true);
  expect(options).toMatchObject({ locale: 'en', initial: { piece: 'slides', view: 'editor', params: { ref: 'q3-report' } } });
  expect(options.disabledPieces).toEqual(['docs', 'spreadsheets', 'pdf', 'export', 'notes', 'stickies']);

  await (await options.loaders.slides()).mount({ host: 'kept' });
  const [context] = office.mountSlides.mock.calls[0];
  expect(context.host).toBe('kept');
  expect(context.deleteDeck).toBeTypeOf('function');
  expect(context.ui.renderStructured).toBeTypeOf('function');
  // The top bar holds the only level-one heading, so the deck list draws its button without Jini's title.
  const heading = render(createElement(context.ui.PageHeading, { title: 'Slides', actions: createElement('button', null, 'New deck') }));
  expect(within(heading.container).queryByRole('heading')).toBeNull();
  expect(within(heading.container).getByRole('button', { name: 'New deck' })).toBeDefined();
  heading.unmount();
  const refresh = vi.fn();
  const stop = context.onChanged({ listener: refresh });
  act(() => add({ operationId: 'read', name: 'om_deck_get' }));
  expect(refresh).not.toHaveBeenCalled();
  act(() => add({ operationId: 'write', name: 'om_deck_add_slide' }));
  expect(refresh).toHaveBeenCalledTimes(1);
  stop();
  expect(listeners.size).toBe(0);

  view.unmount();
  expect(office.destroy).toHaveBeenCalledTimes(1);
  expect(office.removeStylesheet).toHaveBeenCalledTimes(page.assets.filter(path => path.endsWith('.css')).length);
});

it('logs the server error code instead of showing it when the plugin is on but its page fails', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const office = fakeOffice();
  const reply: Outcome<OfficePageData> = { ok: false, error: { code: 'protocol_mismatch', message: 'Deck store unreadable', retryable: false } };
  render(createElement(OfficePage, { ...officeApi({ reply }), session: fakeChat().chat, host: office.host }));
  const note = await screen.findByRole('note');
  expect(note.textContent).toContain('Your slides could not open.');
  expect(note.textContent).toBe('Your slides could not open.Try again');
  await waitFor(() => expect(warn).toHaveBeenCalledWith('A plugin page did not open.', 'protocol_mismatch', 'Deck store unreadable'));
  expect(within(note).queryByRole('link')).toBeNull();
  expect(office.host.importModule).not.toHaveBeenCalled();
  warn.mockRestore();
});

it('names a plugin module that lacks its mount function instead of asking the owner to switch the plugin on', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const host: StudioOfficeHost = { ...fakeOffice().host, importModule: async () => ({}) };
  render(createElement(OfficePage, { ...officeApi(), session: fakeChat().chat, host }));
  const note = await screen.findByRole('note');
  expect(note.textContent).toContain('Your slides could not open.');
  await waitFor(() => expect(warn).toHaveBeenCalledWith('A plugin page did not open.', 'protocol_mismatch', 'The Office plugin module does not export mountOffice'));
  warn.mockRestore();
});

it('loads the Office modules by absolute URL so the dev server cannot add a query the asset route refuses', async () => {
  const { runtime } = testRuntime();
  const importModule = vi.fn(async () => ({}));
  const host = createBrowserOfficeHost({ document, runtime, baseUrl: 'http://127.0.0.1:4310', importModule });
  await host.importModule({ path: assets + '/slides/page.js' });
  expect(importModule).toHaveBeenCalledWith({ url: 'http://127.0.0.1:4310/api/addons/v1/office-assets/slides/page.js' });
});

it.each([
  { piece: 'docs', module: 'docs/page' },
  { piece: 'spreadsheet', module: 'spreadsheets/page' },
  { piece: 'pdf', module: 'pdf/page' },
] as const)('mounts $piece from the installed Office fragment', async ({ piece, module }) => {
  const office = fakeOffice();
  const createPage = vi.fn(() => ({ mount: async () => undefined }));
  const importModule = vi.fn(async ({ path }: { path: string }) => {
    if (path === assets + '/ui/office.js') return { mountOffice: office.mountOffice };
    if (path === assets + '/' + module + '.js') return { createDocsPage: createPage, createSpreadsheetPageAdapter: createPage };
    throw new Error('Unexpected Office asset ' + path);
  });
  render(createElement(OfficePage, { ...officeApi(), piece, session: fakeChat().chat, host: { ...office.host, importModule } }));
  await waitFor(() => expect(office.mountOffice).toHaveBeenCalledTimes(1));
  const [, options] = office.mountOffice.mock.calls[0];
  const pieceId = module.split('/')[0];
  expect(options.initial).toEqual({ piece: pieceId, view: 'list' });
  expect(options.disabledPieces).not.toContain(pieceId);
  expect(page.assets).toContain(assets + '/' + module + '.js');
  if (piece !== 'pdf') expect(importModule).toHaveBeenCalledWith({ path: assets + '/' + module + '.js' });
});

it('says a slow server is slow instead of calling the plugin off, and opens on Try again without a reload', async () => {
  window.history.replaceState(null, '', '/slides');
  const office = fakeOffice();
  const { runtime, api } = officeApi();
  const officePage = vi.fn<() => Promise<Outcome<OfficePageData>>>()
    .mockResolvedValueOnce({ ok: false, error: { code: 'expired', message: 'Server response unavailable', retryable: true } })
    .mockResolvedValue({ ok: true, value: page });
  render(createElement(OfficePage, { runtime, api: { ...api, officePage }, session: fakeChat().chat, host: office.host }));
  const note = await screen.findByRole('note');
  expect(note.textContent).toContain('Office is taking longer than usual.');
  expect(note.textContent).not.toContain('Turn on the Office agent plugin');
  expect(within(note).queryByRole('link', { name: 'Open Agent Plugins' })).toBeNull();
  await userEvent.setup().click(within(note).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(office.mountSlides.mock.calls.length + office.mountOffice.mock.calls.length).toBeGreaterThan(0));
  await waitFor(() => expect(screen.queryByRole('note')).toBeNull());
  expect(officePage).toHaveBeenCalledTimes(2);
});

it('does not infer Office activation from a missing page connection', async () => {
  render(createElement(OfficePage, { ...officeApi(), session: fakeChat().chat }));
  expect((await screen.findByRole('note')).textContent).toBe('Your slides could not open.Try again');
});
