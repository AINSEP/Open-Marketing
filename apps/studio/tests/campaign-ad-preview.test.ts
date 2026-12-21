/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, renderHook, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { campaignDetailSchema, campaignEditReceiptSchema } from '@open-marketing/campaign-wire';
import { createSampleStudioApi, type StudioApiPort, type StudioSnapshot } from '../src/shared/api/index.js';
import { WorkspaceCanvas } from '../src/widgets/workspace-canvas/index.js';
import { CampaignDetail } from '../src/widgets/workspace-canvas/ui/CampaignDetail.js';
import { useCampaignDetail } from '../src/widgets/workspace-canvas/ui/CampaignDetail.hooks.js';
import { completedTool } from './support/addon-calls.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testRuntime } from './support/runtime.js';
import { TestStudioUi } from './support/studio.js';
import { currentRoute } from '../src/shared/navigation/route-location.js';

/** The copy the assistant drafted, parsed through the same wire schema the owner API answers with. */
const campaign = campaignDetailSchema.parse({
  id: 'lumen-launch', title: 'Lumen skin tint launch', status: 'draft', detail: 'traffic', localState: 'draft', revision: 3,
  objective: 'traffic', thumbnailId: 'tint-photo', headline: 'Dewy Skin Tint Launch',
  ads: [{ creativeId: 'tint-photo', destinationUrl: 'https://www.lumen.example/tint', headline: 'Dewy Skin Tint Launch',
    primaryText: 'Glow that lasts all day.', description: 'Free shipping', callToAction: 'shop_now' }],
});

type Tool = NonNullable<StudioApiPort['tool']>;
type Media = NonNullable<StudioApiPort['media']>;
type MediaList = Media['list'];

function contentUrl({ id }: { id: string }) { return '/media/' + id; }
function unexpectedMediaCall(): never { throw new Error('Expected only picture links'); }

function host() {
  const { runtime } = testRuntime();
  const base = createSampleStudioApi({ runtime });
  const list = vi.fn<MediaList>().mockResolvedValue({ ok: true, value: { items: [], cursor: null } });
  const tool = vi.fn<Tool>(async () => completedTool({ output: campaignEditReceiptSchema.parse({ campaignId: campaign.id, revision: 4, localState: 'draft' }) }));
  const media: Media = { list, contentUrl, saveDetails: unexpectedMediaCall, restore: unexpectedMediaCall, purge: unexpectedMediaCall };
  const api: StudioApiPort = { ...base, tool, media };
  return { api, runtime, tool };
}

afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

it('shows a drafted campaign’s whole ad on its detail page: text, picture, site, headline, description and button', () => {
  const { api, runtime } = host();
  render(createElement(CampaignDetail, { row: campaign, api, runtime, refresh() {} }));
  const ad = within(screen.getByRole('article', { name: 'Ad 1' }));
  expect(ad.getByText('Glow that lasts all day.')).toBeDefined();
  expect(ad.getByText('Dewy Skin Tint Launch')).toBeDefined();
  expect(ad.getByText('Free shipping')).toBeDefined();
  expect(ad.getByText('Shop now')).toBeDefined();
  expect(ad.getByText('lumen.example')).toBeDefined();
  expect(ad.getByRole('link', { name: 'https://www.lumen.example/tint' }).getAttribute('href')).toBe('https://www.lumen.example/tint');
  expect(screen.getByRole('article', { name: 'Ad 1' }).querySelector('img')?.getAttribute('src')).toBe('/media/tint-photo');
  expect(screen.getByText('Daily limit')).toBeDefined();
});

it('shows the creative thumbnail, headline and View and Edit buttons on the campaign list card', async () => {
  const { api, runtime } = host();
  const sample = await api.snapshot({});
  if (!sample.ok) throw new Error(sample.error.message);
  const deployed = { ...campaign, id: 'lumen-sent', title: 'Lumen sent', deploymentOperationId: 'deployment' };
  const snapshot: StudioSnapshot = { ...sample.value, mode: 'connected', pages: undefined, cards: [], rows: { campaigns: [campaign, deployed] } };
  render(createElement(WorkspaceCanvas, { snapshot, api, runtime, onOpenChat() {}, target: 'campaigns' }));
  const card = within(screen.getByRole('article', { name: 'Lumen skin tint launch' }));
  expect(card.getByRole('link', { name: 'Lumen skin tint launch' }).getAttribute('href')).toBe('#campaigns?campaign=lumen-launch');
  expect(card.getByText('Dewy Skin Tint Launch')).toBeDefined();
  expect(screen.getByRole('article', { name: 'Lumen skin tint launch' }).querySelector('img')?.getAttribute('src')).toBe('/media/tint-photo');
  fireEvent.click(card.getByRole('button', { name: 'View Lumen skin tint launch' }));
  expect(currentRoute()).toBe('#campaigns?campaign=lumen-launch');
  // Clean routes open the detail at once; go back to the list before checking Edit.
  act(() => { window.history.replaceState(null, '', '/campaigns'); window.dispatchEvent(new HashChangeEvent('hashchange')); });
  const pushed = vi.spyOn(window.history, 'pushState');
  fireEvent.click(within(screen.getByRole('article', { name: 'Lumen skin tint launch' })).getByRole('button', { name: 'Edit Lumen skin tint launch' }));
  expect(pushed.mock.calls.at(-1)?.[2]).toBe('/campaigns?campaign=lumen-launch&edit=1');
  pushed.mockRestore();
  // The detail consumes edit=1 once the editor opens.
  expect(currentRoute()).toBe('#campaigns?campaign=lumen-launch');
  act(() => { window.history.replaceState(null, '', '/campaigns'); window.dispatchEvent(new HashChangeEvent('hashchange')); });
  const sent = within(screen.getByRole('article', { name: 'Lumen sent' }));
  expect(sent.getByRole('button', { name: 'View Lumen sent' })).toBeDefined();
  expect(sent.queryByRole('button', { name: 'Edit Lumen sent' })).toBeNull();
});

it('opens the editor when the campaign is opened through Edit, then drops the flag from the address', () => {
  const { api, runtime } = host();
  window.history.replaceState(null, '', '#campaigns?campaign=lumen-launch&edit=1');
  const view = renderHook(useCampaignDetail, { initialProps: { row: campaign, api, runtime, refresh() {}, startEditing: true }, wrapper: TestStudioUi });
  expect(view.result.current.editor?.fields.ads[0]?.headline).toBe('Dewy Skin Tint Launch');
  expect(currentRoute()).toBe('#campaigns?campaign=lumen-launch');
});

it('edits the ad copy and saves it on the ad, ignoring a button value the contract does not know', async () => {
  const { api, runtime, tool } = host();
  const view = renderHook(useCampaignDetail, { initialProps: { row: campaign, api, runtime, refresh() {} }, wrapper: TestStudioUi });
  act(view.result.current.edit);
  act(() => view.result.current.changeAd({ index: 0, key: 'headline' })({ value: 'Sheer glow, zero cakey' }));
  act(() => view.result.current.changeAd({ index: 0, key: 'callToAction' })({ value: 'SHOP_NOW' }));
  act(() => view.result.current.changeAd({ index: 0, key: 'description' })({ value: ' ' }));
  act(() => view.result.current.changeAd({ index: 0, key: 'callToAction' })({ value: 'learn_more' }));
  const form = render(createElement('form', { onSubmit: view.result.current.save, 'aria-label': 'Campaign editor' }));
  await act(async () => { fireEvent.submit(form.getByRole('form', { name: 'Campaign editor' })); });
  expect(tool).toHaveBeenCalledTimes(1);
  const [{ call }] = tool.mock.calls[0]!;
  expect(call.name).toBe('om_campaign_update');
  expect(call.input).toStrictEqual({ campaignId: campaign.id, expectedRevision: 3, patch: { ads: [{
    creativeId: 'tint-photo', destinationUrl: 'https://www.lumen.example/tint', headline: 'Sheer glow, zero cakey',
    primaryText: 'Glow that lasts all day.', callToAction: 'learn_more',
  }] } });
});
