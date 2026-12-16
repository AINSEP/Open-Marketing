/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { createElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { campaignDetailSchema, campaignEditReceiptSchema, campaignPauseReceiptSchema } from '@open-marketing/campaign-wire';
import { mediaItemSchema } from '@open-marketing/contracts';
import { createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { errorMessage, imageOptions, useCampaignDetail, useCampaignDiscard } from '../src/widgets/workspace-canvas/ui/CampaignDetail.hooks.js';
import { completedTool } from './support/addon-calls.js';
import { testRuntime } from './support/runtime.js';
import { TestStudioUi } from './support/studio.js';

const campaign = campaignDetailSchema.parse({
  id: 'spring & summer', title: 'Spring campaign', status: 'draft', detail: 'Fixture campaign',
  localState: 'draft', revision: 7, objective: 'traffic', missing: ['image', 'ad account'],
  ads: [{ creativeId: 'photo-one', destinationUrl: 'https://example.test/spring' }],
});
const { localState: _localState, ...sentCampaign } = campaign;
const deployedCampaign = campaignDetailSchema.parse({ ...sentCampaign, status: 'active', deploymentOperationId: 'deploy-1' });
const currentHash = '#campaigns?campaign=spring%20%26%20summer';
const duplicateId = 'spring copy & review';
const duplicateHash = '#campaigns?campaign=spring%20copy%20%26%20review';
const media = mediaItemSchema.parse({
  id: 'photo-one', title: 'Spring photo', alt: 'Photo', caption: '', credit: '', status: 'active',
  origin: 'upload', filename: 'photo.png', contentType: 'image/png', width: 64, height: 64,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
});

type Tool = NonNullable<StudioApiPort['tool']>;
type MediaList = NonNullable<StudioApiPort['media']>['list'];

function unexpectedMediaCall(): never { throw new Error('Expected only a campaign media list read'); }

function editReceipt({ id }: { id: string }) {
  return completedTool({ output: campaignEditReceiptSchema.parse({ campaignId: id, revision: 8, localState: 'draft' }) });
}

const completeEdit: Tool = async ({ call }) => editReceipt({ id: call.name === 'om_campaign_duplicate' ? duplicateId : campaign.id });

function fixture(row = campaign) {
  const { runtime } = testRuntime();
  const base = createSampleStudioApi({ runtime });
  const list = vi.fn<MediaList>().mockResolvedValue({ ok: true, value: { items: [], cursor: null } });
  const tool = vi.fn<Tool>(completeEdit);
  const api: StudioApiPort = { ...base, tool, media: {
    list, contentUrl: unexpectedMediaCall, saveDetails: unexpectedMediaCall, restore: unexpectedMediaCall, purge: unexpectedMediaCall,
  } };
  const refresh = vi.fn();
  const props = { row, api, runtime, refresh };
  const view = renderHook(useCampaignDetail, { initialProps: props, wrapper: TestStudioUi });
  return { ...view, props, list, tool, refresh };
}

function route({ hash }: { hash: string }) {
  window.history.replaceState(window.history.state, '', hash || window.location.pathname);
}

let originalUrl: string;
beforeEach(() => {
  originalUrl = window.location.href;
  route({ hash: currentHash });
});
afterEach(() => {
  cleanup();
  window.history.replaceState(window.history.state, '', originalUrl);
});

async function submitForm({ element }: { element: HTMLElement }) {
  expect(fireEvent.submit(element)).toBe(false);
}

async function flushAction({ work }: { work(): void }) {
  work();
}

async function save({ result }: ReturnType<typeof fixture>) {
  const form = render(createElement('form', { onSubmit: result.current.save, 'aria-label': 'Campaign editor' }));
  try {
    const element = form.getByRole('form', { name: 'Campaign editor' });
    await act(submitForm.bind(null, { element }));
  } finally { form.unmount(); }
}

function editName({ result, name }: Pick<ReturnType<typeof fixture>, 'result'> & { name: string }) {
  act(result.current.change({ key: 'name' }).bind(null, { value: name }));
}

function hasAction({ id }: { id: string }, action: ReturnType<typeof useCampaignDetail>['actions'][number]) {
  return action.id === id;
}

async function command({ result, id }: Pick<ReturnType<typeof fixture>, 'result'> & { id: string }) {
  const action = result.current.actions.find(hasAction.bind(null, { id }));
  if (!action) throw new Error('Unknown campaign action ' + id);
  await act(flushAction.bind(null, { work: action.onPress }));
}

it('ignores form submits without an editor and preserves the clean editor without writing', async () => {
  const f = fixture();
  await save(f);
  expect(f.result.current.editor).toBeNull();
  await act(flushAction.bind(null, { work: f.result.current.edit }));
  await save(f);
  expect(f.result.current.editor?.fields.name).toBe('Spring campaign');
  expect(f.result.current.isDirty).toBe(false);
  expect(f.result.current.notice).toBe('');
  expect(f.tool).not.toHaveBeenCalled();
  expect(f.refresh).not.toHaveBeenCalled();
});

it('does not enqueue another save or command while a write is busy', async () => {
  const f = fixture();
  const receipt = Promise.withResolvers<Awaited<ReturnType<typeof f.tool>>>();
  f.tool.mockReturnValueOnce(receipt.promise);
  await act(flushAction.bind(null, { work: f.result.current.edit }));
  editName({ ...f, name: 'First title' });
  await save(f);
  expect(f.result.current.busy).toBe(true);
  editName({ ...f, name: 'Second title' });
  await save(f);
  await command({ ...f, id: 'duplicate' });
  await act(flushAction.bind(null, { work: receipt.resolve.bind(null, editReceipt({ id: campaign.id })) }));
  expect(f.tool).toHaveBeenCalledTimes(1);
  expect(f.tool.mock.calls[0][0].call).toStrictEqual({
    name: 'om_campaign_update', operationId: 'test-1', input: { campaignId: campaign.id, expectedRevision: 7, patch: { name: 'First title' } },
  });
  expect(f.result.current.busy).toBe(false);
  expect(f.result.current.editor).toBeNull();
  expect(f.refresh).toHaveBeenCalledTimes(1);
  expect(window.location.hash).toBe(currentHash);
});

it('blocks a dirty editor from saving against a changed revision', async () => {
  const f = fixture();
  await act(flushAction.bind(null, { work: f.result.current.edit }));
  editName({ ...f, name: 'Keep my draft' });
  f.rerender({ ...f.props, row: { ...campaign, revision: 8 } });
  await save(f);
  expect(f.result.current.notice).toBe('This campaign changed while you were editing. Reload the latest version before saving.');
  expect(f.result.current.editor?.fields.name).toBe('Keep my draft');
  expect(f.tool).not.toHaveBeenCalled();
});

it('shows the check-fields notice and keeps the editor when the patch is invalid', async () => {
  const f = fixture();
  await act(flushAction.bind(null, { work: f.result.current.edit }));
  editName({ ...f, name: '' });
  await save(f);
  expect(f.result.current.notice).toBe('Check the name, dates, daily limit and links before saving.');
  expect(f.result.current.editor?.fields.name).toBe('');
  expect(f.tool).not.toHaveBeenCalled();
});

it('shows a command refusal and keeps the typed draft and route', async () => {
  const f = fixture();
  f.tool.mockResolvedValueOnce({ ok: false, error: { code: 'conflict', message: 'The server revision changed.', retryable: false } });
  await act(flushAction.bind(null, { work: f.result.current.edit }));
  editName({ ...f, name: 'Unsaved name' });
  await save(f);
  expect(f.result.current.notice).toBe('The server revision changed.');
  expect(f.result.current.editor?.fields.name).toBe('Unsaved name');
  expect(f.result.current.busy).toBe(false);
  expect(f.refresh).not.toHaveBeenCalled();
  expect(window.location.hash).toBe(currentHash);
});

it.each([
  { id: 'duplicate', tool: 'om_campaign_duplicate', input: { campaignId: campaign.id }, destination: duplicateHash },
  { id: 'delete', tool: 'om_campaign_delete', input: { campaignId: campaign.id, expectedRevision: 7 }, destination: '#campaigns' },
])('closes and refreshes on $id and navigates from the current campaign', async ({ id, tool, input, destination }) => {
  const f = fixture();
  await act(flushAction.bind(null, { work: f.result.current.edit }));
  await command({ ...f, id });
  expect(f.tool).toHaveBeenCalledTimes(1);
  expect(f.tool.mock.calls[0][0].call).toStrictEqual({ name: tool, operationId: 'test-1', input });
  expect(f.result.current.editor).toBeNull();
  expect(f.refresh).toHaveBeenCalledTimes(1);
  expect(window.location.hash).toBe(destination);
});

it('pauses a deployed campaign through its saved deployment operation', async () => {
  const f = fixture(deployedCampaign);
  f.tool.mockResolvedValueOnce(completedTool({ output: campaignPauseReceiptSchema.parse({
    campaignId: deployedCampaign.id, operationId: 'pause-1', status: 'paused', configured: 'paused',
  }) }));
  expect(f.result.current.canPause).toBe(true);
  await act(flushAction.bind(null, { work: f.result.current.pause }));
  expect(f.tool).toHaveBeenCalledTimes(1);
  expect(f.tool.mock.calls[0][0].call).toStrictEqual({ name: 'om_campaign_pause', operationId: 'test-1',
    input: { campaignId: deployedCampaign.id, deploymentOperationId: 'deploy-1' } });
  expect(f.refresh).toHaveBeenCalledTimes(1);
  expect(f.result.current.notice).toBe('');
});

it('keeps the unconfirmed pause notice and offers no pause once the campaign is paused', async () => {
  const f = fixture(deployedCampaign);
  f.tool.mockResolvedValueOnce(completedTool({ output: campaignPauseReceiptSchema.parse({
    campaignId: deployedCampaign.id, operationId: 'pause-1', status: 'unknown', configured: 'active',
  }) }));
  await act(flushAction.bind(null, { work: f.result.current.pause }));
  expect(f.result.current.notice).toBe('We couldn’t verify the change. Check status before trying again.');
  f.rerender({ ...f.props, row: { ...deployedCampaign, status: 'paused' } });
  expect(f.result.current.canPause).toBe(false);
});

it.each(['duplicate', 'delete'])('still refreshes after %s when navigation overtakes the write', async id => {
  const f = fixture();
  const receipt = Promise.withResolvers<Awaited<ReturnType<typeof f.tool>>>();
  f.tool.mockReturnValueOnce(receipt.promise);
  await act(flushAction.bind(null, { work: f.result.current.edit }));
  await command({ ...f, id });
  expect(f.result.current.busy).toBe(true);
  act(route.bind(null, { hash: '#creative' }));
  await act(flushAction.bind(null, { work: receipt.resolve.bind(null, editReceipt({ id: duplicateId })) }));
  expect(f.result.current.editor).toBeNull();
  expect(f.refresh).toHaveBeenCalledTimes(1);
  expect(window.location.hash).toBe('#creative');
});

const emptyAd = () => ({});

it('makes blank ad fields undefined and leaves existing ads intact at the 20-ad cap', async () => {
  const f = fixture();
  await act(flushAction.bind(null, { work: f.result.current.edit }));
  act(f.result.current.changeAd({ index: 0, key: 'creativeId' }).bind(null, { value: '' }));
  expect(f.result.current.editor?.fields.ads).toStrictEqual([{ creativeId: undefined, destinationUrl: 'https://example.test/spring' }]);
  for (let count = 1; count < 20; count++) act(f.result.current.addAd);
  const expected = [{ creativeId: undefined, destinationUrl: 'https://example.test/spring' }, ...Array.from({ length: 19 }, emptyAd)];
  expect(f.result.current.editor?.fields.ads).toStrictEqual(expected);
  act(f.result.current.addAd);
  expect(f.result.current.editor?.fields.ads).toStrictEqual(expected);
});

it('accepts the supported objectives and formats the missing fields', async () => {
  const f = fixture();
  await act(flushAction.bind(null, { work: f.result.current.edit }));
  act(f.result.current.objective.bind(null, { value: 'leads' }));
  expect(f.result.current.editor?.fields.objective).toBe('leads');
  act(f.result.current.objective.bind(null, { value: 'unknown' }));
  expect(f.result.current.editor?.fields.objective).toBe('leads');
  act(f.result.current.objective.bind(null, { value: 'sales' }));
  expect(f.result.current.editor?.fields.objective).toBe('sales');
  act(f.result.current.objective.bind(null, { value: 'traffic' }));
  expect(f.result.current.editor?.fields.objective).toBe('traffic');
  expect(f.result.current.missing).toBe('Missing: image, ad account');
  f.rerender({ ...f.props, row: { ...campaign, missing: [] } });
  expect(f.result.current.missing).toBe('');
});

it('loads only images from active media during editing and preserves an unavailable selected ID in options', async () => {
  const f = fixture();
  f.list.mockResolvedValueOnce({ ok: true, value: { items: [
    media, { ...media, id: 'video', contentType: 'video/mp4' }, { ...media, id: 'untyped', contentType: null },
  ], cursor: null } });
  expect(f.list).not.toHaveBeenCalled();
  await act(flushAction.bind(null, { work: f.result.current.edit }));
  expect(f.list).toHaveBeenCalledTimes(1);
  expect(f.list.mock.calls[0][0].status).toBe('active');
  expect(f.result.current.images).toEqual([media]);
  const options = [{ value: '', label: 'No image' }, { value: 'photo-one', label: 'Spring photo' }];
  expect(imageOptions({ items: f.result.current.images, selected: 'photo-one', none: 'No image' })).toEqual(options);
  expect(imageOptions({ items: f.result.current.images, selected: 'missing-image', none: 'No image' }))
    .toEqual([...options, { value: 'missing-image', label: 'missing-image' }]);
  expect(imageOptions({ items: [], none: 'No image' })).toEqual([{ value: '', label: 'No image' }]);
});

const mediaFailures: { label: string; list: MediaList }[] = [
  { label: 'refuses', list: async () => ({ ok: false, error: { code: 'unavailable', message: 'Media unavailable', retryable: true } }) },
  { label: 'throws', list: async () => { throw new Error('Media request interrupted'); } },
];

it.each(mediaFailures)('keeps empty image options and the editor usable when media listing $label', async ({ list }) => {
  const f = fixture();
  f.list.mockImplementationOnce(list);
  await act(flushAction.bind(null, { work: f.result.current.edit }));
  expect(f.list).toHaveBeenCalledTimes(1);
  expect(f.result.current.images).toEqual([]);
  expect(f.result.current.notice).toBe('');
  expect(f.result.current.editor?.fields.name).toBe('Spring campaign');
});

it('aborts the in-flight media read when the editor unmounts', async () => {
  const f = fixture();
  const listing = Promise.withResolvers<Awaited<ReturnType<typeof f.list>>>();
  f.list.mockReturnValueOnce(listing.promise);
  await act(flushAction.bind(null, { work: f.result.current.edit }));
  const signal = f.list.mock.calls[0][0].signal;
  expect(signal?.aborted).toBe(false);
  f.unmount();
  expect(signal?.aborted).toBe(true);
  await act(flushAction.bind(null, { work: listing.resolve.bind(null, { ok: true, value: { items: [media], cursor: null } }) }));
});

it.each([
  ['cancelled', 'No changes were made.'],
  ['unavailable', 'We couldn’t verify the change. Check status before trying again.'],
  ['conflict', 'Original server notice.'],
])('reports the exact campaign error message for %s', (code, message) => {
  expect(errorMessage({ code, message: 'Original server notice.' })).toBe(message);
});

function discard({ dirty, busy }: { dirty: boolean; busy: boolean }) {
  const close = vi.fn();
  const props = { dirty, busy, close, id: campaign.id };
  const view = renderHook(useCampaignDiscard, { initialProps: props });
  return { ...view, props, close };
}

const cancelDefault: EventListener = event => event.preventDefault();

async function link({ hash, mouse }: { hash: string; mouse?: MouseEventInit }) {
  const anchor = document.createElement('a');
  const target = document.createElement('span');
  anchor.href = hash;
  anchor.append(target);
  document.body.append(anchor);
  const bubble = vi.fn(cancelDefault);
  document.addEventListener('click', bubble);
  try {
    if (mouse) act(target.dispatchEvent.bind(target, new MouseEvent('click', { bubbles: true, cancelable: true, ...mouse })));
    else await act(userEvent.setup().click.bind(null, target));
    return bubble;
  } finally {
    document.removeEventListener('click', bubble);
    anchor.remove();
  }
}

it('intercepts a dirty editor’s primary link and can keep editing without changing the hash', async () => {
  const { result, close } = discard({ dirty: true, busy: false });
  expect(await link({ hash: '#creative' })).not.toHaveBeenCalled();
  expect(result.current.open).toBe(true);
  act(result.current.keep);
  expect(result.current.open).toBe(false);
  expect(window.location.hash).toBe(currentHash);
  expect(close).not.toHaveBeenCalled();
});

it('lets modified, non-primary, same-route and clean clicks pass through in the DOM', async () => {
  const { result, props, rerender } = discard({ dirty: true, busy: false });
  expect(await link({ hash: '#creative', mouse: { ctrlKey: true } })).toHaveBeenCalledTimes(1);
  expect(await link({ hash: '#creative', mouse: { button: 1 } })).toHaveBeenCalledTimes(1);
  expect(await link({ hash: currentHash })).toHaveBeenCalledTimes(1);
  expect(result.current.open).toBe(false);
  rerender({ ...props, dirty: false, busy: false });
  expect(await link({ hash: '#creative' })).toHaveBeenCalledTimes(1);
  expect(result.current.open).toBe(false);
});

function hashChange({ hash }: { hash: string }) {
  route({ hash });
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

function expectHashChange({ reached }: { reached: ReturnType<typeof vi.fn> }) {
  expect(reached).toHaveBeenCalledTimes(1);
}

it('blocks link and hash navigation without opening discard while the editor is busy', async () => {
  const { result } = discard({ dirty: true, busy: true });
  expect(await link({ hash: '#creative' })).not.toHaveBeenCalled();
  act(hashChange.bind(null, { hash: '#creative' }));
  expect(window.location.hash).toBe(currentHash);
  expect(result.current.open).toBe(false);
});

it('restores the editor hash and passes through the confirmed destination on the ensuing hash change', async () => {
  const { result, close } = discard({ dirty: true, busy: false });
  const reached = vi.fn();
  window.addEventListener('hashchange', reached);
  try {
    act(hashChange.bind(null, { hash: '#creative' }));
    expect(reached).not.toHaveBeenCalled();
    expect(window.location.hash).toBe(currentHash);
    expect(result.current.open).toBe(true);
    act(result.current.confirm);
    expect(close).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#creative');
    await vi.waitFor(expectHashChange.bind(null, { reached }));
    expect(result.current.open).toBe(false);
  } finally { window.removeEventListener('hashchange', reached); }
});

it('cancels a clean editor directly and asks before closing a dirty editor without navigating', () => {
  const { result, close, props, rerender } = discard({ dirty: false, busy: false });
  act(result.current.cancel);
  expect(close).toHaveBeenCalledTimes(1);
  expect(result.current.open).toBe(false);
  rerender({ ...props, dirty: true, busy: false });
  act(result.current.cancel);
  expect(close).toHaveBeenCalledTimes(1);
  expect(result.current.open).toBe(true);
  act(result.current.confirm);
  expect(close).toHaveBeenCalledTimes(2);
  expect(result.current.open).toBe(false);
  expect(window.location.hash).toBe(currentHash);
});
