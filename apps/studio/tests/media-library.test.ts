/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { MediaItem } from '@open-marketing/contracts';
import { MediaLibrary } from '../src/widgets/workspace-canvas/ui/MediaLibrary.js';
import { matchingMedia, mediaFacts } from '../src/widgets/workspace-canvas/ui/MediaLibrary.hooks.js';
import type { MediaLibraryProps } from '../src/widgets/workspace-canvas/ui/MediaLibrary.hooks.js';
import { createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

beforeEach(() => { window.history.replaceState(null, '', '#media-library?tab=library'); });
afterEach(cleanup);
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
  const upload = vi.fn(async (input: { file: File }) => ({ ok: true as const, value: { path: 'new', name: input.file.name, kind: 'image' as const, size: input.file.size } }));
  const completed = new Map<string, MediaItem>();
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>(async ({ call }) => {
    const { assetId } = call.input as { assetId: string };
    const { value } = change({ id: assetId, patch: { status: 'trashed' } });
    completed.set(call.operationId, value);
    return { ok: true, value: { status: 'completed', output: value } };
  });
  const props: MediaLibraryProps = { api: { ...createSampleStudioApi({ runtime }), media, attachments: { upload }, tool,
    async operation({ operationId }) { return { ok: true, value: { status: 'completed', operationId, output: completed.get(operationId)! } }; } }, runtime };
  return { props, media, tool, upload };
}
const control = ({ name }: { name: string }) => document.querySelector<HTMLElement>('[data-agent-element="' + name + '"]')!;

it('describes a picture with only the facts it has and filters on visible words', () => {
  expect(mediaFacts({ item: item({ id: 'a' }) })).toBe('800 × 600 · Uploaded');
  expect(mediaFacts({ item: item({ id: 'a', width: null, height: null, origin: null }) })).toBe('');
  const items = [item({ id: 'a', title: 'Summer sale' }), item({ id: 'b', title: 'Winter', caption: 'Snowy hills' })];
  expect(matchingMedia({ items, search: ' SNOWY ' }).map(entry => entry.id)).toEqual(['b']);
  expect(matchingMedia({ items, search: '' })).toHaveLength(2);
});
it('shows pictures from the server and tells the owner when there are none', async () => {
  const empty = host({ items: [] });
  render(createElement(MediaLibrary, empty.props));
  expect(await screen.findByText('No images yet')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Trash' }));
  expect(screen.getByText('Trash is empty.')).toBeTruthy();
  cleanup();
  window.history.replaceState(null, '', '#media-library?tab=library');
  const filled = host({ items: [item({ id: 'a', alt: 'A poster' })] });
  render(createElement(MediaLibrary, filled.props));
  expect((await screen.findByRole('img', { name: 'A poster' })).getAttribute('src')).toBe('/api/media/a/content');
});
it('moves a picture to trash and back, and deletes only after asking', async () => {
  const fixture = host({ items: [item({ id: 'a' })] });
  render(createElement(MediaLibrary, fixture.props));
  await waitFor(() => expect(control({ name: 'media-trash-a' })).toBeTruthy());
  fireEvent.click(control({ name: 'media-trash-a' }));
  await waitFor(() => expect(control({ name: 'media-restore-a' })).toBeTruthy());
  expect(fixture.tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_media_trash', input: { assetId: 'a' } }) }));
  fireEvent.click(control({ name: 'media-restore-a' }));
  await waitFor(() => expect(control({ name: 'media-trash-a' })).toBeTruthy());
  fireEvent.click(control({ name: 'media-trash-a' }));
  await waitFor(() => expect(control({ name: 'media-purge-a' })).toBeTruthy());
  fireEvent.click(control({ name: 'media-purge-a' }));
  expect(fixture.media.purge).not.toHaveBeenCalled();
  fireEvent.click(control({ name: 'media-purge-cancel' }));
  expect(fixture.media.purge).not.toHaveBeenCalled();
  fireEvent.click(control({ name: 'media-purge-a' }));
  fireEvent.click(control({ name: 'media-purge-confirm' }));
  await waitFor(() => expect(fixture.media.purge).toHaveBeenCalledWith({ id: 'a' }));
  await waitFor(() => expect(document.querySelector('[data-agent-element="media-purge-a"]')).toBeNull());
});
it('saves edited details and uploads each chosen file, stopping at the first refusal', async () => {
  const fixture = host({ items: [item({ id: 'a' })] });
  render(createElement(MediaLibrary, fixture.props));
  await waitFor(() => expect(control({ name: 'media-edit-a' })).toBeTruthy());
  fireEvent.click(control({ name: 'media-edit-a' }));
  fireEvent.change(control({ name: 'media-edit-title' }), { target: { value: 'New name' } });
  fireEvent.click(control({ name: 'media-edit-save' }));
  await waitFor(() => expect(fixture.media.saveDetails).toHaveBeenCalledWith({ id: 'a', details: { title: 'New name', alt: '', caption: '', credit: '' } }));
  await screen.findByText('Details saved.');
  const file = ({ name }: { name: string }) => new File(['x'], name, { type: 'image/png' });
  fixture.upload.mockResolvedValueOnce({ ok: false, error: { code: 'invalid_input', message: 'Refused', retryable: false } } as never);
  fireEvent.change(control({ name: 'media-upload' }), { target: { files: [file({ name: 'one.png' }), file({ name: 'two.png' })] } });
  await screen.findByText('Refused');
  expect(fixture.upload).toHaveBeenCalledTimes(1);
});

it('keeps an edit refusal and the draft inside the Media editor', async () => {
  const fixture = host({ items: [item({ id: 'a' })] });
  fixture.media.saveDetails.mockResolvedValueOnce({ ok: false, error: { code: 'invalid_input', message: 'Fixture edit refused', retryable: false } } as never);
  render(createElement(MediaLibrary, fixture.props));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit details of a' }));
  const dialog = control({ name: 'media-edit-save' }).closest('dialog')!;
  const alt = within(dialog).getByLabelText<HTMLInputElement>('Alt text');
  fireEvent.change(alt, { target: { value: 'Still editing' } });
  fireEvent.click(control({ name: 'media-edit-save' }));
  expect(await within(dialog).findByRole('alert', { hidden: true })).toHaveProperty('textContent', 'Fixture edit refused');
  expect(alt.value).toBe('Still editing');
});
