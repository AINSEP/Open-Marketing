/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithStudioUi as render } from './support/render.js';
import { afterEach, expect, it, vi } from 'vitest';
import { boundedJsonSchema } from '@open-marketing/contracts';
import { MeasurePage } from '../src/pages/measure/index.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';
import { Shell } from '../src/app/shell/Shell.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);
const query = { pluginId: 'fixture-ads', connectionId: 'connection', accountId: 'account', days: { start: '2026-10-01', end: '2026-10-03' } };
const output = { query, currency: 'USD', timezone: 'America/Los_Angeles', attributionModel: 'last_paid_touch_30d.v1',
  workspaceUnattributed: { status: 'available', count: 2 }, complete: false, missingDays: ['2026-10-02'],
  campaigns: [
    { campaign: { pluginId: query.pluginId, accountId: query.accountId, vendorCampaignId: 'campaign-zero' },
      metrics: { spend: '0', impressions: '100', clicks: null, vendorConversions: '2000000' }, verifiedLeads: { status: 'available', count: 0 } },
    { campaign: { pluginId: query.pluginId, accountId: query.accountId, vendorCampaignId: 'lead-only' },
      metrics: { spend: null, impressions: null, clicks: null, vendorConversions: null }, verifiedLeads: { status: 'available', count: 1 } },
  ], observations: [{ day: '2026-10-01', retrievedAt: 2000, dataThrough: 1000, freshness: 'stale', finality: 'provisional', restated: true }] };

const adPlugins: NonNullable<StudioApiPort['addons']>['list'] = async () => ({ ok: true, value: { items: [
  { id: query.pluginId, kind: 'agent-plugin', name: 'Fixture ads', description: '', version: '1', revision: '1', enabled: true, accountKinds: ['ad'] },
], cursor: null } });
/** Shared fixture transport only; no server, vendor or real credentials. */
function fixture(required: { reconnect?: boolean; malformed?: boolean } = {}) {
  const host = testRuntime(), sample = createSampleStudioApi({ runtime: host.runtime });
  const integrations = vi.fn<NonNullable<StudioApiPort['addons']>['integrations']>().mockResolvedValue({ ok: true, value: {
    items: [{ connectionId: query.connectionId, pluginId: query.pluginId, status: required.reconnect ? 'reconnect_required' : 'saved' }], cursor: null,
  } });
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>().mockImplementation(async input => ({ ok: true, value: {
    status: 'completed', output: boundedJsonSchema.parse(required.malformed ? { campaigns: [{ metrics: { spend: '1.5' } }] }
      : input.call.name === 'om_measure_refresh' ? { jobId: 'job', operationId: 'job-operation', status: 'enqueued' } : output),
  } }));
  const defaultAccount = vi.fn<NonNullable<StudioApiPort['tool']>>().mockResolvedValue({ ok: true, value: {
    status: 'completed', output: { account: null },
  } });
  const api: StudioApiPort = { ...sample, addons: { ...sample.addons!, integrations, list: adPlugins },
    tool: input => input.call.name === 'om_measure_account_default' ? defaultAccount(input) : tool(input) };
  return { ...host, api, tool, integrations, defaultAccount };
}
async function choosePeriod(required: { panel?: HTMLElement } = {}) {
  const fields = required.panel ? within(required.panel) : screen;
  await waitFor(() => expect(fields.getByRole('combobox', { name: 'Connection' }).textContent).toBe('Fixture ads'));
  fireEvent.change(fields.getByLabelText('Account ID'), { target: { value: query.accountId } });
  fireEvent.change(fields.getByLabelText('Start date'), { target: { value: query.days.start } });
  fireEvent.change(fields.getByLabelText('End date (exclusive)'), { target: { value: query.days.end } });
}

it('separates platform conversions and OM leads, preserving zero/unavailable and attribution evidence', async () => {
  const f = fixture();
  render(createElement(MeasurePage, { api: f.api, runtime: f.runtime }));
  await choosePeriod();
  fireEvent.click(screen.getByRole('button', { name: 'Load' }));
  const campaign = await screen.findByRole('rowheader', { name: 'campaign-zero' });
  const row = within(campaign.closest('tr')!);
  expect(row.getByRole('cell', { name: '0 USD' })).toBeTruthy();
  expect(row.getByRole('cell', { name: 'Unavailable' })).toBeTruthy();
  expect(row.getByRole('cell', { name: '0' })).toBeTruthy();
  expect(row.getByRole('cell', { name: '2' })).toBeTruthy();
  expect(screen.getByRole('columnheader', { name: 'Conversions (reported by platform)' })).toBeTruthy();
  expect(screen.getByRole('columnheader', { name: 'Leads (OM-verified)' })).toBeTruthy();
  expect(within(screen.getByRole('rowheader', { name: 'lead-only' }).closest('tr')!).getAllByRole('cell', { name: 'Unavailable' })).toHaveLength(4);
  expect(screen.getByText(/Workspace unattributed enquiries: 2/)).toBeTruthy();
  expect(screen.getByText(/Last paid touch within 30 days.*last_paid_touch_30d.v1/).textContent).toContain('only after consent');
  expect(screen.getByText(/Coverage: Incomplete. Missing days: 2026-10-02/)).toBeTruthy();
  expect(screen.getByText(/2026-10-01: stale; provisional;.*restated/)).toBeTruthy();
  expect(f.integrations).toHaveBeenCalledWith({ query: { limit: 100 }, signal: expect.any(AbortSignal) });
  fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: 'other-account' } });
  expect(screen.queryByRole('table')).toBeNull();
});

it('shows connected saved results without the legacy measurement setup prompt', async () => {
  const f = fixture();
  const host = testStudio();
  const sample = await f.api.snapshot({});
  if (!sample.ok) throw new Error('Missing snapshot fixture');
  const api: StudioApiPort = { ...f.api, snapshot: async () => ({ ok: true, value: { ...sample.value, mode: 'connected', pages: undefined } }) };
  try {
    render(createElement(Shell, { ...host.props, api }));
    await act(async () => { await host.props.navigation.apply({ input: { kind: 'navigate', actionId: 'open-measure', target: 'measure' } }); });
    fireEvent.click(await screen.findByRole('tab', { name: 'Campaign results' }));
    const panel = screen.getByRole('tabpanel', { name: 'Campaign results' });
    await choosePeriod({ panel });
    fireEvent.click(within(panel).getByRole('button', { name: 'Load' }));
    expect(await screen.findByRole('rowheader', { name: 'campaign-zero' })).toBeDefined();
    expect(screen.queryByText(/Connect an account to start measurement/)).toBeNull();
  } finally { host.dispose(); }
});

it('offers Try again when the connections cannot be read, then loads them', async () => {
  const f = fixture();
  f.integrations.mockResolvedValueOnce({ ok: false, error: { code: 'unavailable', message: 'Fixture outage', retryable: true } });
  render(createElement(MeasurePage, { api: f.api, runtime: f.runtime }));
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Connection' }).textContent).toBe('Fixture ads'));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('uses integrations readiness for reconnect guidance', async () => {
  const f = fixture({ reconnect: true });
  render(createElement(MeasurePage, { api: f.api, runtime: f.runtime }));
  await screen.findByText(/Reconnect required/);
  expect(screen.getByRole('link', { name: 'Open Agent Plugins' }).getAttribute('href')).toBe('#/addons/agent-plugins');
  expect(f.tool).not.toHaveBeenCalled();
});

it('refreshes without a caller syncId and reads persisted results only on Load', async () => {
  const f = fixture();
  render(createElement(MeasurePage, { api: f.api, runtime: f.runtime }));
  await choosePeriod();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText(/Refresh queued. Use Load/);
  expect(screen.getByRole('button', { name: 'Check status' })).toBeTruthy();
  expect(screen.queryByRole('table')).toBeNull();
  expect(f.tool).toHaveBeenCalledOnce();
  expect(f.tool).toHaveBeenLastCalledWith({ call: { name: 'om_measure_refresh', operationId: expect.stringMatching(/^test-/),
    input: { query } }, signal: expect.any(AbortSignal) });
  fireEvent.click(screen.getByRole('button', { name: 'Load' }));
  await screen.findByRole('table');
  expect(f.tool).toHaveBeenCalledTimes(2);
  expect(f.tool).toHaveBeenLastCalledWith({ call: { name: 'om_measure_results', input: { query }, operationId: expect.stringMatching(/^test-/) }, signal: expect.any(AbortSignal) });
  fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: 'other-account' } });
  expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
  expect(f.pending()).toBe(0);
});

it('shows a definite reporting refusal without opening a review or status check', async () => {
  const f = fixture();
  f.tool.mockResolvedValueOnce({ ok: false, error: { code: 'forbidden', retryable: false, message: 'Capability account binding unavailable' } });
  render(createElement(MeasurePage, { api: f.api, runtime: f.runtime }));
  await choosePeriod();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('Capability account binding unavailable');
  expect(screen.queryByRole('article', { name: 'Review tool call' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
  expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(false);
});

it('approves one reporting refresh and reads its reconcile status without retrying', async () => {
  const f = fixture();
  let operationId = '';
  f.tool.mockImplementationOnce(async ({ call }) => {
    operationId = call.operationId;
    return { ok: true, value: { status: 'pending', operationId, cardId: 'refresh-card' } };
  });
  const approvalCard = vi.fn<NonNullable<StudioApiPort['approvalCard']>>().mockImplementation(async () => ({ ok: true, value: {
    cardId: 'refresh-card', operationId, argumentsDigest: 'a'.repeat(64), arguments: { tool: 'om_measure_refresh', input: { query } },
    classification: 'write', allowedChoices: ['allow', 'cancel'], expiresAt: 301000,
  } }));
  const approve = vi.fn<StudioApiPort['approve']>().mockResolvedValue({ ok: true, value: { status: 'recorded' } });
  const operation = vi.fn<NonNullable<StudioApiPort['operation']>>().mockImplementation(async () => ({ ok: true, value: {
    status: 'completed', operationId, output: { jobId: 'job', operationId: 'job-operation', status: 'enqueued' },
  } }));
  const api = { ...f.api, approvalCard, approve, operation };
  const view = render(createElement(MeasurePage, { api, runtime: f.runtime }));
  await choosePeriod();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  const review = within(await screen.findByRole('article', { name: 'Review tool call' }));
  expect(approvalCard).toHaveBeenCalledWith({ cardId: 'refresh-card', signal: expect.any(AbortSignal) });
  expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(review.getByRole('button', { name: 'Allow' }));
  await review.findByText(/Choice recorded/);
  expect(approve).toHaveBeenCalledWith({ response: expect.objectContaining({ cardId: 'refresh-card', operationId, argumentsDigest: 'a'.repeat(64), choice: 'allow' }), signal: expect.any(AbortSignal) });
  fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
  await screen.findByText(/Refresh queued/);
  expect(operation).toHaveBeenCalledExactlyOnceWith({ operationId, signal: expect.any(AbortSignal) });
  expect(screen.queryByRole('article', { name: 'Review tool call' })).toBeNull();
  const reconciled = { ok: true, value: { status: 'completed', output: { jobId: 'job', operationId: 'job-operation', state: 'reconcile' } } } as const;
  f.tool.mockResolvedValueOnce(reconciled);
  fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
  await screen.findByText('Interrupted. Check results before requesting a new refresh.');
  expect(f.tool.mock.calls.map(([request]) => request.call.name)).toEqual(['om_measure_refresh', 'om_jobs_get']);
  expect(f.tool.mock.calls[1]?.[0].call.input).toEqual({ jobId: 'job' });

  const late = Promise.withResolvers<typeof reconciled>();
  f.tool.mockReturnValueOnce(late.promise);
  fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
  const oldScope = f.tool.mock.lastCall?.[0].signal;
  view.rerender(createElement(MeasurePage, { api: { ...api }, runtime: f.runtime }));
  await act(async () => late.resolve(reconciled));
  expect(oldScope?.aborted).toBe(true);
  expect(screen.queryByText(/^Interrupted/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
});

it('restores the scoped refresh receipt after remount and only reads job status', async () => {
  const f = fixture();
  const storage = new Map<string, string>();
  const props: Parameters<typeof MeasurePage>[0] = { api: f.api, runtime: f.runtime, storage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
  } };
  const first = render(createElement(MeasurePage, props));
  await choosePeriod();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText(/Refresh queued/);
  first.unmount();

  f.tool.mockResolvedValueOnce({ ok: true, value: { status: 'completed',
    output: { jobId: 'job', operationId: 'job-operation', state: 'reconcile' } } });
  const reopened = render(createElement(MeasurePage, props));
  fireEvent.click(await screen.findByRole('button', { name: 'Check status' }));
  await screen.findByText('Interrupted. Check results before requesting a new refresh.');
  expect(f.tool.mock.calls.map(([input]) => input.call.name)).toEqual(['om_measure_refresh', 'om_jobs_get']);
  expect(f.tool.mock.lastCall?.[0].call.input).toEqual({ jobId: 'job' });
  reopened.unmount();

  f.integrations.mockResolvedValueOnce({ ok: true, value: { items: [], cursor: null } });
  render(createElement(MeasurePage, props));
  await screen.findByText(/No connections available/);
  expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
});

it('rejects malformed output without rendering rows', async () => {
  const f = fixture({ malformed: true });
  render(createElement(MeasurePage, { api: f.api, runtime: f.runtime }));
  await choosePeriod();
  fireEvent.click(screen.getByRole('button', { name: 'Load' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Results unavailable');
  expect(screen.queryByRole('table')).toBeNull();
});

it('rejects more than 31 days before calling a tool', async () => {
  const f = fixture();
  render(createElement(MeasurePage, { api: f.api, runtime: f.runtime }));
  await choosePeriod();
  fireEvent.change(screen.getByLabelText('End date (exclusive)'), { target: { value: '2026-11-02' } });
  fireEvent.click(screen.getByRole('button', { name: 'Load' }));
  expect((await screen.findByRole('alert')).textContent).toContain('1–31 days');
  expect(f.tool).not.toHaveBeenCalled();
});

it('keeps the connection setup link after Load validates an empty workspace', async () => {
  const f = fixture();
  f.integrations.mockResolvedValue({ ok: true, value: { items: [], cursor: null } });
  render(createElement(MeasurePage, { api: f.api, runtime: f.runtime }));
  await screen.findByRole('link', { name: 'Open Agent Plugins' });
  fireEvent.click(screen.getByRole('button', { name: 'Load' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Choose a connection');
  expect(screen.getByRole('link', { name: 'Open Agent Plugins' }).getAttribute('href')).toBe('#/addons/agent-plugins');
  expect(f.tool).not.toHaveBeenCalled();
});

it('prefills a named account only for the visible saved connection', async () => {
  const f = fixture();
  f.defaultAccount.mockResolvedValueOnce({ ok: true, value: { status: 'completed',
    output: { account: { pluginId: query.pluginId, connectionId: query.connectionId, accountId: query.accountId, label: 'Fixture Ads' } } } });
  render(createElement(MeasurePage, { api: f.api, runtime: f.runtime }));
  await screen.findByText('Fixture Ads');
  expect(screen.getByLabelText<HTMLInputElement>('Account ID').value).toBe(query.accountId);
  fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: 'other-account' } });
  expect(screen.queryByText('Fixture Ads')).toBeNull();
});
