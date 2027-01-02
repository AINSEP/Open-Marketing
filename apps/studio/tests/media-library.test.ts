/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { executePageCapability } from '@jini-ai/agentic';
import type { MediaItem, ToolCall } from '@open-marketing/contracts';
import { MediaLibrary } from '../src/widgets/workspace-canvas/ui/MediaLibrary.js';
import { MediaSharing } from '../src/widgets/workspace-canvas/ui/MediaSharing.js';
import { MediaShareDialog } from '../src/widgets/workspace-canvas/ui/MediaShare.js';
import type { MediaLibraryProps } from '../src/widgets/workspace-canvas/ui/MediaLibrary.hooks.js';
import { createHttpStudioApi, createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { Shell } from '../src/app/shell/Shell.js';
import { stubStudioDialogs, testStudio } from './support/studio.js';
import { renderWithStudioUi as render } from './support/render.js';
import { createChatSession, createStudioPageDriver, createWatchMode } from '../src/features/chat-run/index.js';
import { testRuntime } from './support/runtime.js';
import { createProjectionRevisions } from '../src/shared/api/projections.js';

let restoreDialogs: () => void;
beforeEach(() => {
  restoreDialogs = stubStudioDialogs();
  window.history.replaceState(null, '', '#media-library?tab=library');
});
afterEach(() => { cleanup(); restoreDialogs(); });
const item = (input: Partial<MediaItem> & { id: string }): MediaItem => ({ title: input.id, alt: '', caption: '', credit: '', filename: input.id + '.png', contentType: 'image/png',
  width: 800, height: 600, origin: 'upload', status: 'active', createdAt: '2026-11-05T00:00:00.000Z', updatedAt: '2026-11-05T00:00:00.000Z', ...input });
function host(required: { items: MediaItem[] }) {
  const { runtime } = testRuntime();
  const store = { items: required.items };
  const change = ({ id, patch }: { id: string; patch: Partial<MediaItem> }) => {
    store.items = store.items.map(entry => entry.id === id ? { ...entry, ...patch } : entry);
    return { ok: true as const, value: store.items.find(entry => entry.id === id)! };
  };
  const media = {
    list: vi.fn(async (input: { status: MediaItem['status'] }) => ({ ok: true as const, value: { items: store.items.filter(entry => entry.status === input.status), cursor: null } })),
    contentUrl: (input: { id: string }) => '/api/media/' + input.id + '/content',
    saveDetails: vi.fn(async (input: { id: string; details: Partial<MediaItem> }) => change({ id: input.id, patch: input.details })),
    restore: vi.fn(async (input: { id: string }) => change({ id: input.id, patch: { status: 'active' } })),
    purge: vi.fn(async (input: { id: string }) => { store.items = store.items.filter(entry => entry.id !== input.id); return { ok: true as const, value: { purged: true as const } }; }),
  };
  const upload = vi.fn<NonNullable<NonNullable<StudioApiPort['media']>['upload']>>(async ({ filename }) => {
    const contentType = filename.endsWith('.mp4') ? 'video/mp4' : 'image/png';
    const added = item({ id: filename, filename, contentType });
    store.items = [...store.items, added];
    return { ok: true, value: added };
  });
  const completed = new Map<string, MediaItem>();
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>(async ({ call }) => {
    const { assetId } = call.input as { assetId: string };
    const { value } = change({ id: assetId, patch: { status: 'trashed' } });
    completed.set(call.operationId, value);
    return { ok: true, value: { status: 'completed', output: value } };
  });
  const props: MediaLibraryProps = { api: { ...createSampleStudioApi({ runtime }), media: { ...media, upload }, tool,
    async operation({ operationId }) { return { ok: true, value: { status: 'completed', operationId, output: completed.get(operationId)! } }; } }, runtime };
  return { props, media, tool, upload, store };
}
const control = ({ name }: { name: string }) => document.querySelector<HTMLElement>('[data-agent-element="' + name + '"]')!;

async function mediaAction({ action, title }: { action: string; title: string }) {
  fireEvent.click(await screen.findByRole('button', { name: `Actions for "${title}"` }));
  fireEvent.click(await screen.findByRole('menuitem', { name: action }));
}
it('shows pictures from the server and tells the owner when there are none', async () => {
  const empty = host({ items: [] });
  render(createElement(MediaLibrary, empty.props));
  expect(await within(screen.getByRole('tabpanel')).findByText('No media found')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Trash' }));
  expect(await within(screen.getByRole('tabpanel')).findByText('No media found')).toBeTruthy();
  cleanup();
  window.history.replaceState(null, '', '#media-library?tab=library');
  const filled = host({ items: [item({ id: 'a', alt: 'A poster', filename: 'launch.png', caption: 'Launch day' }), item({ id: 'b', alt: 'B poster' })] });
  render(createElement(MediaLibrary, filled.props));
  expect((await screen.findByRole('img', { name: 'A poster' })).getAttribute('src')).toBe('/api/media/a/content');
  await screen.findByRole('img', { name: 'B poster' });
  const search = screen.getByRole('textbox', { name: 'Search media' });
  for (const value of ['launch.png', 'Launch day']) {
    fireEvent.change(search, { target: { value } });
    expect(screen.getByRole('img', { name: 'A poster' })).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'B poster' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByRole('img', { name: 'B poster' })).toBeTruthy();
  }
});

it('shows an image another tool saved, such as an approved generation, without pressing Refresh', async () => {
  const projections = createProjectionRevisions();
  const open = host({ items: [item({ id: 'a', alt: 'A poster' })] });
  render(createElement(MediaLibrary, { ...open.props, api: { ...open.props.api, projections } }));
  await screen.findByRole('img', { name: 'A poster' });
  open.store.items = [...open.store.items, item({ id: 'generated', alt: 'Dewy Skin Tint product photo' })];
  act(() => projections.media.invalidate());
  expect((await screen.findByRole('img', { name: 'Dewy Skin Tint product photo' })).getAttribute('src')).toBe('/api/media/generated/content');
});

it('keeps the assistant outside the Media preview interactive', async () => {
  const { props } = host({ items: [item({ id: 'photo' })] });
  render(createElement(MediaLibrary, props));
  fireEvent.click(await screen.findByRole('button', { name: 'View "photo" larger' }));
  const preview = await screen.findByRole('dialog', { name: 'photo' });
  expect(preview.hasAttribute('data-test-modal')).toBe(false);
});

it('opens Share from a gallery card and uses the current asset after lightbox navigation', async () => {
  const { props, tool } = host({ items: [
    item({ id: 'poster', createdAt: '2026-11-06T00:00:00.000Z' }),
    item({ id: 'clip', filename: 'clip.mp4', contentType: 'video/mp4' }),
  ] });
  tool.mockResolvedValue({ ok: true, value: { status: 'completed', output: {
    providers: [{ id: 'fixture', label: 'Fixture Drive', connected: true, expiry: false }], shares: [],
  } } });
  render(createElement(MediaSharing, props));
  const card = (await screen.findByRole('heading', { name: 'poster' })).closest('article')!;
  fireEvent.click(await within(card).findByRole('button', { name: 'Share' }));
  const dialog = await screen.findByRole('dialog', { name: 'Share media' });
  await within(dialog).findByRole('button', { name: 'Create share link' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  fireEvent.click(within(card).getByRole('button', { name: 'View "poster" larger' }));
  const preview = await screen.findByRole('dialog', { name: 'poster' });
  fireEvent.click(within(preview).getByRole('button', { name: 'Next' }));
  await within(preview).findByRole('heading', { name: 'clip' });
  fireEvent.click(await within(preview).findByRole('button', { name: 'Share' }));
  expect(await within(await screen.findByRole('dialog', { name: 'Share media' })).findByText('clip')).toBeTruthy();
  await waitFor(() => expect(tool.mock.calls.map(([{ call }]) => [call.name, call.input])).toEqual([
    ['media_share_status', { mediaId: 'poster' }],
    ['media_share_status', { mediaId: 'clip' }],
  ]));
});

it('creates a share link through the selected connected destination', async () => {
  const { props, tool } = host({ items: [] });
  const url = 'https://fixture.test/share/poster';
  const status = {
    providers: [{ id: 'first', label: 'First Drive', connected: true, expiry: false },
      { id: 'second', label: 'Second Drive', connected: true, expiry: false }], shares: [],
  };
  tool.mockImplementation(async ({ call }) => ({
    ok: true, value: { status: 'completed', output: call.name === 'media_share' ? { provider: 'second', url } : status },
  }));
  render(createElement(MediaShareDialog, { ...props, item: { id: 'poster', title: 'Poster', active: true }, close() {} }));
  const picker = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Share via' });
  expect(picker.labels?.[0]?.getAttribute('data-jini-part')).toBe('kit.field-label');
  expect(picker.value).toBe('first');
  fireEvent.change(picker, { target: { value: 'second' } });
  expect(picker.value).toBe('second');
  fireEvent.click(screen.getByRole('button', { name: 'Create share link' }));
  expect((await screen.findByRole('link', { name: url })).getAttribute('href')).toBe(url);
  expect(tool.mock.calls[1]?.[0].call).toMatchObject({ name: 'media_share', input: { mediaId: 'poster', provider: 'second' } });
});

it('discovers and clicks only the published preview controls and captures the displayed asset at send', async () => {
  const { props } = host({ items: [item({ id: 'a', alt: 'First picture', createdAt: '2026-11-06T00:00:00.000Z' }), item({ id: 'b', alt: 'Second picture' })] });
  const { runtime, api } = props;
  const mounted = render(createElement('main', { 'data-agent-page': 'media-library' }, createElement(MediaLibrary, props)));
  const currentRun = () => ({ runId: 'run', expiresAt: 2000 });
  const page = createStudioPageDriver({ dom: { root: mounted.container, pages: {} }, currentRun, runtime, localWriteHandles: new Set(),
    browser: { timers: runtime.timers, reducedMotion: () => true, scroll() {}, highlightClass: 'fixture', fadeAnimationName: 'fixture-fade', cleanupFallbackMs: 50 } });
  const watch = createWatchMode({ root: mounted.container, currentRun, runtime, page, bindToken: () => undefined });
  const start = vi.fn<StudioApiPort['start']>(async () => ({ ok: true, value: { ...currentRun(), status: 'pending' } }));
  api.start = start;
  api.events = async function* () { yield { ok: true, value: { runId: 'run', protocolVersion: 1, eventId: 'end', sequence: 1, correlationId: 'correlation', traceId: 'trace', kind: 'ended', payload: {} } }; };
  const session = createChatSession({ api, runtime, watchTurn: input => watch.turn({ ...input, attached: false }),
    async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
  const click = ({ handle }: { handle: string }) => executePageCapability({ driver: page.driver, capabilityId: 'page.click', input: { handle } });
  try {
    const preview = await screen.findByRole('button', { name: 'View "a" larger' });
    const found = await executePageCapability({ driver: page.driver, capabilityId: 'page.find_elements', input: { query: 'media-item-a-expand' } });
    expect(found).toMatchObject({ elements: [expect.objectContaining({ handle: 'media-item-a-expand' })] });
    await expect(click({ handle: 'media-item-a-edit' })).rejects.toThrow('This control cannot be clicked by the assistant. Use the tool catalog for business actions.');
    const duplicate = preview.cloneNode(true); preview.after(duplicate);
    await expect(click({ handle: 'media-item-a-expand' })).rejects.toThrow(); duplicate.parentNode?.removeChild(duplicate);
    preview.hidden = true; await expect(click({ handle: 'media-item-a-expand' })).rejects.toThrow(); preview.hidden = false;
    await act(async () => { await click({ handle: 'media-item-a-expand' }); });
    await expect(click({ handle: 'media-lightbox-prev' })).rejects.toThrow('disabled');
    await act(async () => { await click({ handle: 'media-lightbox-next' }); });
    expect(within(screen.getByRole('dialog')).getByRole('img', { name: 'Second picture' })).toBeTruthy();
    await session.send({ text: 'Describe this one.' });
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ watch: false, screen: { page: 'media-library', tab: 'library', activeTab: 'library', selection: { kind: 'lightbox', id: 'b' } } }));
    await act(async () => { await click({ handle: 'media-lightbox-prev' }); });
    expect(within(screen.getByRole('dialog')).getByRole('img', { name: 'First picture' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Trash' }));
    await expect(click({ handle: 'media-item-a-expand' })).rejects.toThrow();
  } finally { session.dispose(); watch.dispose(); page.dispose(); }
});
it('moves a picture to trash and back, and refreshes both lists after a purge receipt', async () => {
  const fixture = host({ items: [item({ id: 'a' })] });
  render(createElement(MediaLibrary, fixture.props));
  await mediaAction({ action: 'Trash', title: 'a' });
  await waitFor(() => expect(fixture.tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_media_trash', input: { assetId: 'a' } }) })));
  fireEvent.click(screen.getByRole('tab', { name: 'Trash' }));
  await mediaAction({ action: 'Restore', title: 'a' });
  fireEvent.click(screen.getByRole('tab', { name: 'Library' }));
  await mediaAction({ action: 'Trash', title: 'a' });
  fireEvent.click(screen.getByRole('tab', { name: 'Trash' }));
  await mediaAction({ action: 'Delete permanently', title: 'a' });
  const confirmation = await screen.findByRole('alertdialog', { name: 'Delete permanently?' });
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Delete permanently' }));
  await waitFor(() => expect(fixture.media.purge).toHaveBeenCalledWith({ id: 'a' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Actions for "a"' })).toBeNull());
});

it('keeps a deleted file off the screen and says so plainly when the list cannot be reloaded', async () => {
  const fixture = host({ items: [item({ id: 'a', status: 'trashed' }), item({ id: 'b', status: 'trashed' })] });
  render(createElement(MediaLibrary, fixture.props));
  fireEvent.click(await screen.findByRole('tab', { name: 'Trash' }));
  await mediaAction({ action: 'Delete permanently', title: 'a' });
  const confirmation = await screen.findByRole('alertdialog', { name: 'Delete permanently?' });
  fixture.media.list.mockImplementation(async () => ({ ok: false, error: { code: 'invalid_input', message: 'Media repository collection limit exceeded', retryable: false } }) as never);
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Delete permanently' }));
  expect((await screen.findAllByText('Could not load the latest list of media.')).length).toBeGreaterThan(0);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Actions for "a"' })).toBeNull());
  expect(screen.getByRole('button', { name: 'Actions for "b"' })).toBeTruthy();
  expect(screen.queryByText('Media repository collection limit exceeded')).toBeNull();
});

it.each(['purge', 'edit'] as const)('renders one exact media %s review above open editors and restores focus on denial', async kind => {
  const studio = testStudio();
  const { runtime } = studio.props;
  const media = host({ items: [item({ id: 'a', status: kind === 'purge' ? 'trashed' : 'active' })] }).media;
  const calls: ToolCall[] = [];
  let denied = false;
  const api = createHttpStudioApi({ baseUrl: 'http://fixture.test', runtime, observer: { observe() {} },
    async fetch(url, init) {
      const path = new URL(String(url)).pathname;
      if (path === '/api/tools/call') calls.push(JSON.parse(String(init?.body)) as ToolCall);
      if (path.endsWith('/answer')) denied = JSON.parse(String(init?.body)).choice === 'cancel';
      const [call] = calls;
      if (path.endsWith('/answer')) return Response.json({ ok: true, value: { status: 'recorded' } });
      if (path.endsWith('/card')) return Response.json({ ok: true, value: {
        cardId: 'card', operationId: call.operationId, argumentsDigest: 'a'.repeat(64), arguments: { tool: call.name, input: call.input },
        allowedChoices: ['allow', 'cancel'], expiresAt: 301000, classification: kind === 'purge' ? 'destructive' : 'write',
      } });
      return Response.json({ ok: true, value: { status: denied ? 'cancelled' : 'pending', operationId: call.operationId, ...(denied ? {} : { cardId: 'card' }) } });
    } });
  studio.props.navigation.select({ target: 'media-library' });
  const mounted = render(createElement(Shell, { ...studio.props, api: { ...api, snapshot: studio.props.api.snapshot,
    media: { ...api.media!, list: media.list } } }));
  try {
    if (kind === 'purge') {
      fireEvent.click(await screen.findByRole('tab', { name: 'Trash' }));
      await mediaAction({ action: 'Delete permanently', title: 'a' });
      const confirmation = await screen.findByRole('alertdialog', { name: 'Delete permanently?' });
      fireEvent.click(within(confirmation).getByRole('button', { name: 'Delete permanently' }));
    } else {
      fireEvent.click(await screen.findByRole('button', { name: 'Edit details' }));
      const title = control({ name: 'media-edit-title' });
      expect(title.closest('dialog')?.getAttribute('data-jini-part')).toBe('media.editor');
      title.focus(); fireEvent.change(title, { target: { value: 'Keep the draft' } });
      fireEvent.click(control({ name: 'media-edit-save' }));
    }
    const review = await screen.findByRole('dialog', { name: kind === 'purge' ? 'Confirm destructive action' : 'Review tool call' });
    const cancel = within(review).getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel);
    const escape = new Event('cancel', { cancelable: true });
    fireEvent(review, escape);
    fireEvent.click(review);
    expect(escape.defaultPrevented).toBe(true);
    expect(review.hasAttribute('open')).toBe(true);
    expect(denied).toBe(false);
    expect(calls).toEqual([expect.objectContaining({ name: kind === 'purge' ? 'om_media_purge' : 'om_media_update_details', input: expect.objectContaining({ assetId: 'a' }) })]);
    // The button of a permanent delete says what it does, not "Allow".
    if (kind === 'purge') expect(within(review).getByRole('button', { name: 'Delete permanently' })).toBeTruthy();
    fireEvent.click(cancel);
    await waitFor(() => expect(denied).toBe(true));
    await act(async () => { studio.timer.advance({ ms: 1000 }); });
    await waitFor(() => expect(review.hasAttribute('open')).toBe(false));
    if (kind === 'purge') {
      // Backing out is not a failure: the first confirm closes too, with no error box.
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(screen.queryByText('Operation cancelled.')).toBeNull();
    }
    if (kind === 'edit') {
      expect((control({ name: 'media-edit-title' }) as HTMLInputElement).value).toBe('Keep the draft');
      await waitFor(() => expect(document.activeElement).toBe(control({ name: 'media-edit-title' })));
    }
    expect(calls).toHaveLength(1);
  } finally {
    mounted.unmount(); api.toolOperations?.dispose(); studio.dispose();
  }
});
it('saves edited details and uploads each chosen file, stopping at the first refusal', async () => {
  const fixture = host({ items: [item({ id: 'a' })] });
  render(createElement(MediaLibrary, fixture.props));
  await waitFor(() => expect(control({ name: 'media-item-a-edit' })).toBeTruthy());
  fireEvent.click(control({ name: 'media-item-a-edit' }));
  fireEvent.change(control({ name: 'media-edit-title' }), { target: { value: 'New name' } });
  fireEvent.click(control({ name: 'media-edit-save' }));
  await waitFor(() => expect(fixture.media.saveDetails).toHaveBeenCalledWith({ id: 'a', details: { title: 'New name', alt: '', caption: '', credit: '' } }));
  await screen.findByRole('heading', { name: 'New name' });
  const file = ({ name, type = 'image/png' }: { name: string; type?: string }) => new File(['x'], name, { type });
  const picker = control({ name: 'media-upload-file' });
  const submit = screen.getByRole('button', { name: 'Upload media' });
  fireEvent.change(picker, { target: { files: [file({ name: 'image.png' }), file({ name: 'video.mp4', type: 'video/mp4' })] } });
  fireEvent.click(submit);
  await screen.findByRole('button', { name: 'View "image.png" larger' });
  await screen.findByRole('button', { name: 'View "video.mp4" larger' });
  await screen.findByText('Uploaded');
  expect(fixture.upload.mock.calls.map(([input]) => [input.filename, input.dataBase64])).toEqual([['image.png', 'eA=='], ['video.mp4', 'eA==']]);
  fixture.upload.mockClear();
  fixture.upload.mockResolvedValueOnce({ ok: false, error: { code: 'invalid_input', message: 'Refused', retryable: false } });
  fireEvent.change(picker, { target: { files: [file({ name: 'one.png' }), file({ name: 'two.png' })] } });
  fireEvent.click(submit);
  await screen.findByText('Refused');
  expect(fixture.upload).toHaveBeenCalledTimes(1);
});

it('keeps an edit refusal and the draft inside the Media editor', async () => {
  const fixture = host({ items: [item({ id: 'a' })] });
  fixture.media.saveDetails.mockResolvedValueOnce({ ok: false, error: { code: 'invalid_input', message: 'Fixture edit refused', retryable: false } } as never);
  render(createElement(MediaLibrary, fixture.props));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit details' }));
  const dialog = control({ name: 'media-edit-save' }).closest('dialog')!;
  const alt = within(dialog).getByLabelText<HTMLInputElement>('Alt');
  fireEvent.change(alt, { target: { value: 'Still editing' } });
  fireEvent.click(control({ name: 'media-edit-save' }));
  expect(await within(dialog).findByRole('alert', { hidden: true })).toHaveProperty('textContent', 'Fixture edit refused');
  expect(alt.value).toBe('Still editing');
});

it('puts the search and upload toolbar below the Library and Trash tabs', async () => {
  render(createElement(MediaLibrary, host({ items: [] }).props));
  const tabs = await screen.findByRole('tablist', { name: 'Page sections' });
  const search = screen.getByRole('textbox', { name: 'Search media' });
  expect(tabs.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('restores the selected asset through the tool API and displays it in Library', async () => {
  const { runtime } = testRuntime();
  const calls: ToolCall[] = [];
  let photo = item({ id: 'poster', alt: 'Spring poster', status: 'trashed' });
  const api = createHttpStudioApi({ baseUrl: 'http://fixture.test', runtime, observer: { observe() {} },
    async fetch(url, init) {
      const request = new URL(String(url));
      if (request.pathname === '/api/media') {
        const items = request.searchParams.get('status') === photo.status ? [photo] : [];
        return Response.json({ ok: true, value: { items, cursor: null } });
      }
      if (request.pathname !== '/api/tools/call') throw new Error('Unexpected request');
      const call = JSON.parse(String(init?.body)) as ToolCall;
      calls.push(call);
      photo = { ...photo, status: 'active' };
      return Response.json({ ok: true, value: { status: 'completed', output: photo } });
    } });
  if (!api.media) throw new Error('Missing HTTP media port');
  render(createElement(MediaLibrary, { api: { ...api, media: api.media }, runtime }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Trash' }));
  await mediaAction({ action: 'Restore', title: 'poster' });
  await waitFor(() => expect(calls).toEqual([{ name: 'om_media_restore', input: { assetId: 'poster' }, operationId: expect.any(String) }]));
  await within(screen.getByRole('tabpanel')).findByText('No media found');
  fireEvent.click(screen.getByRole('tab', { name: 'Library' }));
  expect((await screen.findByRole('img', { name: 'Spring poster' })).getAttribute('src')).toBe('/api/media/poster/content');
});
