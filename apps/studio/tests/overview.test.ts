/** @vitest-environment jsdom */
import { act, cleanup, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AddonSummary, AssistantSettingsStatus, MediaItem, Outcome } from '@open-marketing/contracts';
import { generationAllowanceSettingsSchema } from '@open-marketing/contracts';
import { Shell } from '../src/app/shell/Shell.js';
import { createChatSession } from '../src/features/chat-run/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { stubStudioDialogs, testStudio } from './support/studio.js';

// The Dashboard fills in over several requests, which takes longer than the default second on a busy CI machine.
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

afterEach(cleanup);
const campaign = { id: 'campaign-1', title: 'Summer hats', detail: 'traffic · References: 52544890305398', status: 'partial', channelIds: ['search-ads'] };
const media: MediaItem = { id: 'media-1', title: 'Summer hats photo', filename: 'hats.png', alt: '', caption: '', credit: '', contentType: 'image/png',
  width: 200, height: 200, origin: 'upload', status: 'active', createdAt: '2026-12-04T00:00:00Z', updatedAt: '2026-12-04T00:00:00Z' };
const addons: AddonSummary[] = [
  { id: 'search-ads', kind: 'agent-plugin', name: 'Search Ads', description: '', version: '1', enabled: true, revision: '1', accountKinds: ['ad'] },
  { id: 'social-publishing', kind: 'agent-plugin', name: 'Social Publishing', description: '', version: '1', enabled: true, revision: '1', accountKinds: ['social'] },
];
const ready: AssistantSettingsStatus = { settings: { mode: 'model', provider: 'provider', model: 'model', connectionId: 'connection' }, ready: true, status: 'ready',
  runtimes: [{ id: 'provider', name: 'Provider', mode: 'model', available: true, authStatus: 'ok', models: [{ id: 'model', label: 'Model' }], reasoningOptions: [] }] };
const brandKit = { business: { name: 'Summer hats', facts: [] }, offers: [], audience: { pains: [], goals: [] }, voice: { use: [], avoid: [] },
  prohibitedClaims: [], colours: [], fonts: [], logoAssetIds: [], assetIds: [] };
const unavailable = { ok: false, error: { code: 'not_implemented', message: 'Fixture operation unavailable', retryable: false } } as const;
function ok<T>({ value }: { value: T }): Outcome<T> { return { ok: true, value }; }

async function overviewHost({ complete = false, assistant = ready, installation = 'missing' }: {
  complete?: boolean; assistant?: AssistantSettingsStatus; installation?: 'installed' | 'missing' | 'unavailable';
} = {}) {
  const host = testStudio({ hashRoutes: true });
  const { api: base, navigation, runtime } = host.props;
  const initial = await base.snapshot({});
  if (!initial.ok) throw new Error('Sample snapshot unavailable');
  const snapshot = { ...initial.value, pages: undefined, mode: 'connected' as const,
    rows: { ...initial.value.rows, workspaces: [campaign], campaigns: [campaign] } };
  let allowance = { amount: snapshot.allowance.daily, revision: 4, dayTimezone: snapshot.allowance.timezone };
  const saved = addons.map(addon => ({ pluginId: addon.id, connectionId: addon.id, status: 'saved' as const }));
  const api: StudioApiPort = { ...base, snapshot: async () => ok({ value: snapshot }),
    settings: vi.fn(async () => ok({ value: assistant })), start: vi.fn(base.start),
    browserBackends: vi.fn(async () => ok({ value: { items: [{ pluginId: 'other-browser', label: 'Example Companion', installUrl: 'https://example.com/browser/install', installation }] } })),
    addons: { ...base.addons!, list: async () => ok({ value: { items: addons, cursor: null } }),
      integrations: vi.fn(async () => ok({ value: { items: complete ? saved : [], cursor: null } })) },
    media: { list: vi.fn(async ({ status }: { status: MediaItem['status'] }) => ok({ value: { items: complete && status === 'active' ? [media] : [], cursor: null } })),
      upload: async () => unavailable, saveDetails: async () => unavailable, restore: async () => unavailable, purge: async () => unavailable,
      contentUrl: ({ id }) => '/api/media/' + encodeURIComponent(id) + '/content' },
    tool: vi.fn<NonNullable<StudioApiPort['tool']>>(async ({ call }) => {
      if (call.name === 'om_brand_get') return ok({ value: { status: 'completed', output: complete ? { revision: 1, at: 1, status: 'draft', kit: brandKit } : null } });
      if (call.name === 'om_allowance_get') return ok({ value: { status: 'completed', output: allowance } });
      if (call.name === 'om_paid_sending_allowance_get') return ok({ value: { status: 'completed', output: { dailyLimit: { minorUnits: 500, currency: 'USD' }, timezone: 'UTC', revision: 2 } } });
      if (call.name !== 'om_allowance_set') return unavailable;
      allowance = generationAllowanceSettingsSchema.parse(call.input);
      snapshot.allowance = { daily: allowance.amount, remaining: allowance.amount, timezone: allowance.dayTimezone };
      return ok({ value: { status: 'completed', output: allowance } });
    }),
  };
  const session = createChatSession({ api, runtime, navigate: input => navigation.apply({ input: input.action }) });
  const preferences = new Map<string, string>();
  const storage: Pick<Storage, 'getItem' | 'setItem'> = { getItem: (key: string) => preferences.get(key) ?? null, setItem: (key: string, value: string) => { preferences.set(key, value); } };
  return { api, props: { ...host.props, api, session, appearance: { root: null, storage } },
    dispose() { session.dispose(); host.dispose(); } };
}

it.each([
  ['Make an ad', 'Help me draft a new ad campaign.'],
  ['See how my ads are doing', 'Show me how my ads did'],
])('opens the editable assistant draft from %s without sending', async (label, prompt) => {
  const host = await overviewHost();
  try {
    render(createElement(Shell, host.props));
    const tiles = await screen.findByRole('region', { name: 'What do you want to do?' });
    await act(() => host.props.session.refreshRuntime());
    await userEvent.click(within(tiles).getByRole('button', { name: new RegExp('^' + label) }));
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBeDefined();
    const draft = await screen.findByPlaceholderText<HTMLTextAreaElement>('Ask the assistant to do something…');
    await waitFor(() => expect(draft.value).toContain(prompt));
    expect(draft.disabled).toBe(false);
    fireEvent.change(draft, { target: { value: 'My edited request' } });
    expect(draft.value).toBe('My edited request');
    expect(host.api.start).not.toHaveBeenCalled();
  } finally { host.dispose(); }
});

it('opens the New image form from Create an image instead of prefilling chat', async () => {
  const host = await overviewHost();
  try {
    render(createElement(Shell, host.props));
    const tiles = await screen.findByRole('region', { name: 'What do you want to do?' });
    const tile = within(tiles).getByRole('link', { name: /^Create an image(?! or video)/ });
    expect(tile.getAttribute('href')).toBe('#creative?tab=generations&new=image');
    expect(within(tiles).queryByRole('button', { name: /^Create an image/ })).toBeNull();
    expect(host.api.start).not.toHaveBeenCalled();
  } finally { host.dispose(); }
});

it('prefills the one composer, with no second draft box, when AI still needs setup', async () => {
  const host = await overviewHost({ assistant: { settings: { mode: 'sandbox', model: 'sandbox', connectionId: null }, ready: false, status: 'sandbox' } });
  try {
    render(createElement(Shell, host.props));
    const actions = await screen.findByRole('region', { name: 'What do you want to do?' });
    await userEvent.click(within(actions).getByRole('button', { name: /^Make an ad/ }));
    const composer = await screen.findByPlaceholderText<HTMLTextAreaElement>('Ask the assistant to do something…');
    await waitFor(() => expect(composer.value).toContain('Help me draft a new ad campaign.'));
    expect(composer.disabled).toBe(false);
    expect(screen.queryByRole('textbox', { name: 'Message draft' })).toBeNull();
    expect(document.querySelectorAll('#om-chat textarea')).toHaveLength(1);
  } finally { host.dispose(); }
});

it('links to the selected campaign and keeps reference IDs off the Dashboard', async () => {
  const host = await overviewHost();
  try {
    render(createElement(Shell, host.props));
    const link = await screen.findByRole('link', { name: /Summer hats Search Ads Not finished: open to complete/ }, { timeout: 5_000 });
    expect(screen.queryByText(/52544890305398|References:/)).toBeNull();
    await userEvent.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: 'Campaigns' })).toBeDefined();
    const selected = await screen.findByRole('heading', { name: 'Summer hats' });
    expect(selected.closest('[data-selected-campaign="true"]')).toBeTruthy();
  } finally { host.dispose(); }
});

it('updates the campaign accessible name in place and keeps its selection target when channel metadata arrives late', async () => {
  const host = await overviewHost();
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = () => resolve(); });
  const list = host.api.addons!.list;
  host.api.addons!.list = async input => { await gate; return list(input); };
  try {
    render(createElement(Shell, host.props));
    const pending = await screen.findByRole('link', { name: /Summer hats Not finished: open to complete/ });
    expect(pending.getAttribute('href')).toBe('#campaigns?campaign=campaign-1');
    expect(screen.queryByRole('link', { name: /Summer hats Search Ads/ })).toBeNull();
    await act(async () => { release(); });
    const ready = await screen.findByRole('link', { name: /Summer hats Search Ads Not finished: open to complete/ }, { timeout: 5_000 });
    expect(ready).toBe(pending);
    expect(ready.getAttribute('href')).toBe('#campaigns?campaign=campaign-1');
    await userEvent.click(ready);
    expect(await screen.findByRole('heading', { level: 1, name: 'Campaigns' })).toBeDefined();
    const selected = await screen.findByRole('heading', { name: 'Summer hats' });
    expect(selected.closest('[data-selected-campaign="true"]')).toBeTruthy();
  } finally { host.dispose(); }
});

it('opens account setup without opening the assistant', async () => {
  const host = await overviewHost();
  try {
    render(createElement(Shell, host.props));
    await userEvent.click(await screen.findByRole('link', { name: /^Connect an account/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Agent Plugins' })).toBeDefined();
    expect(screen.queryByRole('complementary', { name: 'Assistant' })).toBeNull();
  } finally { host.dispose(); }
});

async function recentMediaLink() {
  const section = await screen.findByRole('region', { name: 'Recent media' });
  return within(section).findByRole('link', { name: media.title });
}

it.each(['installed', 'unavailable'] as const)('hides the completed checklist when companion status is %s', async installation => {
  const host = await overviewHost({ complete: true, installation });
  try {
    render(createElement(Shell, host.props));
    await act(() => host.props.session.refreshRuntime());
    await recentMediaLink();
    await waitFor(() => expect(host.api.tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_brand_get' }) })));
    expect(host.api.browserBackends).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Getting started' })).toBeNull());
  } finally { host.dispose(); }
});

it('keeps the Browser link when the host confirms that the companion is missing', async () => {
  const host = await overviewHost({ complete: true, installation: 'missing' });
  try {
    render(createElement(Shell, host.props));
    await act(() => host.props.session.refreshRuntime());
    const link = await screen.findByRole('link', { name: /^Install Example Companion/ }, { timeout: 5_000 });
    expect(link.getAttribute('href')).toBe('#browser');
    expect(host.api.browserBackends).toHaveBeenCalled();
  } finally { host.dispose(); }
});

it('opens a recent thumbnail in the existing Media preview', async () => {
  const host = await overviewHost({ complete: true });
  const restoreDialogs = stubStudioDialogs();
  try {
    render(createElement(Shell, host.props));
    await userEvent.click(await recentMediaLink());
    expect(await screen.findByRole('heading', { level: 1, name: 'Media' })).toBeDefined();
    const dialog = await screen.findByRole('dialog', {}, { timeout: 4000 });
    expect(within(dialog).getByRole('img', { name: media.title })).toBeTruthy();
  } finally { cleanup(); restoreDialogs(); host.dispose(); }
}, 10000);

it('remembers a checklist dismissal after returning to the Dashboard', async () => {
  const host = await overviewHost();
  try {
    render(createElement(Shell, host.props));
    await userEvent.click(await screen.findByRole('button', { name: 'Dismiss checklist' }));
    await userEvent.click(screen.getByRole('link', { name: 'See all campaigns' }));
    await screen.findByRole('heading', { level: 1, name: 'Campaigns' });
    await userEvent.click(screen.getByRole('link', { name: 'Dashboard' }));
    await screen.findByRole('heading', { name: 'Recent campaigns' });
    expect(screen.queryByRole('heading', { name: 'Getting started' })).toBeNull();
  } finally { host.dispose(); }
}, 10000);

it('shows the current paid-sending limit inside its own card and labels its field', async () => {
  const host = await overviewHost();
  try {
    render(createElement(Shell, host.props));
    await userEvent.click(await screen.findByRole('link', { name: 'Change limit' }));
    const paid = await screen.findByRole('region', { name: 'Paid sending' });
    expect(await within(paid).findByText('$5.00/day')).toBeDefined();
    await userEvent.click(within(paid).getByRole('button', { name: 'Change sending limit' }));
    expect(await within(paid).findByRole('textbox', { name: 'Daily paid-sending limit (USD)' })).toBeDefined();
  } finally { host.dispose(); }
});

it('opens the allowance setting and refreshes the Dashboard after a confirmed change', async () => {
  const host = await overviewHost();
  try {
    render(createElement(Shell, host.props));
    await userEvent.click(await screen.findByRole('link', { name: 'Change limit' }));
    const generation = await screen.findByRole('region', { name: 'Generation allowance' });
    const paid = screen.getByRole('region', { name: 'Paid sending' });
    expect(within(paid).getByRole('button', { name: 'Change sending limit' })).toBeDefined();
    expect(within(paid).queryByRole('button', { name: 'Change limit' })).toBeNull();
    await userEvent.click(within(generation).getByRole('button', { name: 'Change limit' }));
    const input = await screen.findByRole('textbox', { name: 'Daily generation limit (USD)' });
    fireEvent.change(input, { target: { value: '12.30' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save limit' }));
    await screen.findByText('Daily limit saved.');
    expect(host.api.tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_allowance_set',
      input: expect.objectContaining({ amount: { currency: 'USD', minorUnits: 1230 }, revision: 4 }) }) }));
    await userEvent.click(screen.getByRole('link', { name: 'Dashboard' }));
    expect(await screen.findByText('AI images and videos: $12.30 left today')).toBeDefined();
  } finally { host.dispose(); }
});

it('shows recent media while later pages are still arriving', async () => {
  const host = await overviewHost({ complete: true });
  let release: () => void = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  host.api.media!.list = async ({ cursor }) => {
    if (!cursor) return ok({ value: { items: [media], cursor: media.id } });
    await pending;
    return ok({ value: { items: [], cursor: null } });
  };
  try {
    render(createElement(Shell, host.props));
    const widget = within(await screen.findByRole('region', { name: 'Recent media' }));
    expect(await widget.findByRole('link', { name: media.title })).toBeTruthy();
    expect(widget.queryByText('Loading media…')).toBeNull();
  } finally {
    await act(async () => { release(); });
    host.dispose();
  }
});
