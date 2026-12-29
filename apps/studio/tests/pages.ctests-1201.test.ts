import { installFixture } from './support/addon-calls.js';
/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithStudioUi as render } from './support/render.js';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentPluginsPage, PluginsPage } from '../src/pages/addons/index.js';
import { MeasurePage } from '../src/pages/measure/index.js';
import { createHttpStudioApi, createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort, StudioRow, StudioSnapshot } from '../src/shared/api/index.js';
import { Overview, WorkspaceCanvas } from '../src/widgets/workspace-canvas/index.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

function pageHost() {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  return { runtime, api, addons: api.addons! };
}

async function connectedSnapshot(required: Pick<StudioSnapshot, 'metrics' | 'rows'>) {
  const { api } = pageHost();
  const result = await api.snapshot({});
  if (!result.ok) throw new Error(result.error.message);
  const { allowance, rows } = result.value;
  const snapshot: StudioSnapshot = {
    workspace: 'Northwind', mode: 'connected', allowance, messages: [], cards: [],
    metrics: required.metrics, rows: { ...Object.fromEntries(Object.keys(rows).map(key => [key, []])), ...required.rows },
  };
  return snapshot;
}

function serverHost(required: { snapshot: StudioSnapshot }) {
  const { runtime } = testRuntime();
  const api = createHttpStudioApi({
    runtime, baseUrl: 'https://studio.example.test', observer: { observe() {} },
    fetch: async () => Response.json({ ok: true, value: required.snapshot }),
  });
  return { api, runtime };
}

async function showCanvas(required: { snapshot: StudioSnapshot; target: 'campaigns' }) {
  const { api, runtime } = serverHost({ snapshot: required.snapshot });
  const result = await api.snapshot({});
  if (!result.ok) throw new Error(result.error.message);
  render(createElement(WorkspaceCanvas, { api, runtime, snapshot: result.value, target: required.target, onOpenChat: vi.fn() }));
}

const springFlight: StudioRow = {
  id: 'northwind-spring', title: 'Northwind spring flight', detail: 'Search account · reference NW-203', status: 'paused',
};

function campaignCard({ row }: { row: StudioRow }) {
  const card = within(screen.getByRole('article', { name: row.title }));
  expect(card.getByRole('link', { name: row.title }).getAttribute('href')).toBe('#campaigns?campaign=' + row.id);
  expect(card.getByRole('heading', { name: row.title })).toBeTruthy();
  return card;
}

describe('Campaigns canvas', () => {
  it('shows connected server rows with their recorded statuses and details', async () => {
    const autumnFlight = { id: 'northwind-autumn', title: 'Northwind autumn flight', detail: 'Display account · reference NW-217', status: 'draft' };
    const sentFlight = { ...springFlight, id: 'northwind-sent', title: 'Northwind sent flight', deploymentOperationId: 'sent-flight' };
    const snapshot = await connectedSnapshot({ metrics: [], rows: { campaigns: [springFlight, autumnFlight, sentFlight] } });
    await showCanvas({ snapshot, target: 'campaigns' });

    const spring = campaignCard({ row: springFlight });
    const autumn = campaignCard({ row: autumnFlight });
    const sent = campaignCard({ row: sentFlight });
    expect(spring.getByText('Paused · saved here only')).toBeTruthy();
    expect(spring.getByText(springFlight.detail)).toBeTruthy();
    expect(autumn.getByText('Draft')).toBeTruthy();
    expect(sent.getByText('Paused · at ad platform')).toBeTruthy();
    expect(autumn.getByText(autumnFlight.detail)).toBeTruthy();
    expect(sent.getByText(sentFlight.detail)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /ask the assistant to draft one|^allow$/i })).toBeNull();
  });

  it('rejects a server snapshot that mixes valid and malformed campaign rows', async () => {
    const malformed = { ...springFlight, id: '', title: 'Invalid campaign' };
    const snapshot = await connectedSnapshot({ metrics: [], rows: { campaigns: [springFlight, malformed] } });
    const { api } = serverHost({ snapshot });
    const result = await api.snapshot({});
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(result).not.toHaveProperty('value');
  });
});

const reportQuery = {
  pluginId: 'sample-key-service', connectionId: 'reporting', accountId: 'northwind-search',
  days: { start: '2026-11-01', end: '2026-11-08' },
};
const emptyReport = {
  query: reportQuery, currency: 'USD', timezone: 'America/Los_Angeles', attributionModel: 'last_paid_touch_30d.v1',
  workspaceUnattributed: { status: 'available', count: 0 }, complete: true, missingDays: [], campaigns: [], observations: [],
};

function reportWithCampaign(required: { accountId: string; campaignId: string }) {
  const { accountId, campaignId } = required;
  return {
    ...emptyReport, query: { ...reportQuery, accountId }, campaigns: [{
      campaign: { pluginId: reportQuery.pluginId, accountId, vendorCampaignId: campaignId },
      metrics: { spend: '0', impressions: '10', clicks: '0', vendorConversions: '0' },
      verifiedLeads: { status: 'available', count: 0 },
    }],
  };
}

const adPlugins: NonNullable<StudioApiPort['addons']>['list'] = async () => ({ ok: true, value: { items: [
  { id: reportQuery.pluginId, kind: 'agent-plugin', name: 'Fixture ads', description: '', version: '1', revision: '1', enabled: true, accountKinds: ['ad'] },
], cursor: null } });

async function showConnectedMeasure(required: { tool: NonNullable<StudioApiPort['tool']>; connectionIds?: readonly string[] }) {
  const { api, addons, runtime } = pageHost();
  const { pluginId, connectionId } = reportQuery;
  for (const id of required.connectionIds ?? [connectionId]) {
    const saved = await addons.connect({ request: { pluginId, connectionId: id, plaintext: 'fixture-token' } });
    if (!saved.ok) throw new Error(saved.error.message);
  }
  const discoverAccount = vi.fn<NonNullable<StudioApiPort['tool']>>().mockResolvedValue({
    ok: true, value: { status: 'completed', output: { account: null } },
  });
  const tool: NonNullable<StudioApiPort['tool']> = request => request.call.name === 'om_measure_account_default'
    ? discoverAccount(request) : required.tool(request);
  render(createElement(MeasurePage, { api: { ...api, addons: { ...addons, list: adPlugins }, tool }, runtime }));
  const label = required.connectionIds ? `Fixture ads (${connectionId})` : 'Fixture ads';
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Connection' }).textContent).toBe(label));
  expect(discoverAccount).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    call: expect.objectContaining({ name: 'om_measure_account_default', input: {} }),
  }));
  fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: reportQuery.accountId } });
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: reportQuery.days.start } });
  fireEvent.change(screen.getByLabelText('End date (exclusive)'), { target: { value: reportQuery.days.end } });
}

describe('Measure', () => {
  it('guides an owner with no connections to Agent Plugins and refuses to load results', async () => {
    const { api, runtime } = pageHost();
    const tool = vi.fn<NonNullable<StudioApiPort['tool']>>();
    render(createElement(MeasurePage, { api: { ...api, tool }, runtime }));

    const setup = await screen.findByRole('link', { name: 'Open Agent Plugins' });
    expect(setup.getAttribute('href')).toBe('#/addons/agent-plugins');
    const picker = screen.getByRole('combobox', { name: 'Connection' });
    fireEvent.click(picker);
    const options = within(await screen.findByRole('listbox'));
    expect(options.getAllByRole('option').map(option => option.textContent)).toEqual(['Choose a connection']);
    fireEvent.click(options.getByRole('option', { name: 'Choose a connection', selected: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    expect(screen.getByRole('alert').textContent).toContain('Choose a connection');
    expect(screen.queryByRole('table')).toBeNull();
    expect(tool).not.toHaveBeenCalled();
  });

  it('shows a successful empty report for the selected saved connection and period', async () => {
    const tool = vi.fn<NonNullable<StudioApiPort['tool']>>().mockResolvedValue({ ok: true, value: { status: 'completed', output: emptyReport } });
    await showConnectedMeasure({ tool });

    expect(tool).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    const table = within(await screen.findByRole('table', { name: 'Persisted campaign results' }));
    expect(table.getByRole('cell', { name: 'No campaign observations or attributed leads for this period.' })).toBeTruthy();
    expect(screen.getByText('Coverage: Complete. Missing days: None.')).toBeTruthy();
    expect(screen.getByText(/^Workspace unattributed enquiries: 0\./)).toBeTruthy();
    expect(tool).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      call: expect.objectContaining({ name: 'om_measure_results', input: { query: reportQuery } }),
    }));
  });

  it('clears the saved campaign rows when the owner switches connections', async () => {
    const tool = vi.fn<NonNullable<StudioApiPort['tool']>>().mockResolvedValue({ ok: true, value: {
      status: 'completed', output: reportWithCampaign({ accountId: reportQuery.accountId, campaignId: 'search-flight' }),
    } });
    await showConnectedMeasure({ tool, connectionIds: [reportQuery.connectionId, 'alternate-reporting'] });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    expect(await screen.findByRole('rowheader', { name: 'search-flight' })).toBeTruthy();

    const picker = screen.getByRole('combobox', { name: 'Connection' });
    fireEvent.click(picker);
    const options = within(await screen.findByRole('listbox'));
    expect(options.getByRole('option', { name: `Fixture ads (${reportQuery.connectionId})`, selected: true })).toBeTruthy();
    fireEvent.click(options.getByRole('option', { name: 'Fixture ads (alternate-reporting)' }));
    expect(picker.textContent).toBe('Fixture ads (alternate-reporting)');
    expect(screen.queryByRole('table')).toBeNull();
    expect(tool).toHaveBeenCalledOnce();
  });

  it('shows a connection-read failure without claiming the workspace has no connections', async () => {
    const { api, addons, runtime } = pageHost();
    const integrations = vi.fn<typeof addons.integrations>().mockResolvedValue({
      ok: false, error: { code: 'unavailable', message: 'Fixture connection read failed', retryable: false },
    });
    render(createElement(MeasurePage, { api: { ...api, addons: { ...addons, integrations } }, runtime }));

    expect((await screen.findByRole('alert')).textContent).toContain('Connections unavailable');
    expect(screen.queryByText(/No connections available/)).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  // Regression: Measure rendered results for a different account when the response echoed the wrong query.
  it('refuses a saved report returned for a different account', async () => {
    const tool = vi.fn<NonNullable<StudioApiPort['tool']>>().mockResolvedValue({ ok: true, value: {
      status: 'completed', output: reportWithCampaign({ accountId: 'northwind-display', campaignId: 'other-account-campaign' }),
    } });
    await showConnectedMeasure({ tool });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Load' })); });
    expect(tool).toHaveBeenCalledOnce();
    expect(screen.queryByRole('rowheader', { name: 'other-account-campaign' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Results unavailable');
  });
});

describe('Plugins', () => {
  it('reveals each credential card inside its own Agent Plugin row', async () => {
    const { api, runtime } = pageHost();
    render(createElement(AgentPluginsPage, { api, runtime }));
    const key = within(await screen.findByRole('listitem', { name: 'Sample key service' }));
    const oauth = within(await screen.findByRole('listitem', { name: 'Sample OAuth service' }));
    const connectKey = await key.findByRole('button', { name: 'Connect Sample key service' });
    const connectOauth = await oauth.findByRole('button', { name: 'Connect Sample OAuth service' });

    expect(key.queryByRole('article', { name: 'Token connection' })).toBeNull();
    fireEvent.click(connectKey);
    expect(key.getByRole('article', { name: 'Token connection' })).toBeTruthy();
    expect(oauth.queryByRole('article', { name: 'Token connection' })).toBeNull();
    expect(oauth.queryByRole('article', { name: 'Client configuration' })).toBeNull();
    fireEvent.click(connectOauth);
    expect(oauth.getByRole('article', { name: 'Client configuration' })).toBeTruthy();
    expect(key.queryByRole('article', { name: 'Client configuration' })).toBeNull();
  });

  it('shows help for an unsupported credential card without exposing a save form', async () => {
    const { api, addons, runtime } = pageHost();
    const oauthStatus: typeof addons.oauthStatus = async input => {
      const result = await addons.oauthStatus(input);
      if (!result.ok || !('credentialCards' in result.value)) return result;
      const credentialCards = result.value.credentialCards.map(card => ({ ...card, actionSupported: false }));
      return { ok: true, value: { ...result.value, credentialCards } };
    };
    render(createElement(AgentPluginsPage, { api: { ...api, addons: { ...addons, oauthStatus } }, runtime }));
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Sample key service' }));

    const card = within(await screen.findByRole('article', { name: 'Token connection' }));
    expect(card.getByText('Setup unavailable on this server.')).toBeTruthy();
    expect(card.getByRole('link', { name: 'Token help' }).getAttribute('href')).toBe('https://example.test/help');
    expect(card.queryByLabelText('Access token')).toBeNull();
    expect(card.queryByRole('button', { name: 'Save token' })).toBeNull();
  });

  it('keeps Agent Plugin credential setup out of the general Plugins list', async () => {
    const { api, addons, runtime } = pageHost();
    const installed = await installFixture({ api: api, input: { kind: 'plugin', upload: { kind: 'zip', base64: 'AQ==' } } });
    if (!installed.ok) throw new Error(installed.error.message);
    render(createElement(PluginsPage, { api, runtime }));

    expect(await screen.findByRole('listitem', { name: installed.value.name })).toBeTruthy();
    expect(screen.queryByRole('listitem', { name: 'Sample key service' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Connect / })).toBeNull();
  });
});

describe('Overview', () => {
  it('shows an empty campaign list and the live remaining limit', async () => {
    const snapshot = await connectedSnapshot({ rows: {}, metrics: [
      { label: 'Campaigns', value: '0', detail: 'Recorded campaigns in this workspace.' },
      { label: 'AI generation limit', value: '$8.40 left today', detail: 'Includes unresolved reservations.' },
    ] });
    const { api, runtime } = pageHost();
    render(createElement(Overview, { api: { ...api, addons: undefined, tool: undefined }, runtime, settings: null, onPrompt: vi.fn(), snapshot }));

    expect(screen.getByText('No campaigns yet')).toBeTruthy();
    expect(screen.getByText('AI images and videos: $7.60 left today')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Change limit' }).getAttribute('href')).toBe('#settings?tab=allowance');
    expect(screen.queryByText(/recorded campaigns|reservations/i)).toBeNull();
  });

  it('renders recent campaign links even with no snapshot metrics', async () => {
    const snapshot = await connectedSnapshot({ metrics: [], rows: { workspaces: [springFlight] } });
    const { api, runtime } = pageHost();
    render(createElement(Overview, { api: { ...api, addons: undefined, tool: undefined }, runtime, settings: null, onPrompt: vi.fn(), snapshot }));

    expect(screen.getByRole('heading', { name: 'Recent campaigns' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Northwind spring flight/ })).toBeTruthy();
    expect(screen.queryByText(/NW-203|Preview workspace/)).toBeNull();
  });
});
