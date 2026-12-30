// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ObservabilityGroup, ObservabilitySummary } from '@open-marketing/contracts';
import { createObservabilityClient } from '@jini-ai/observability/client';
import { ObservabilityPage } from '../src/pages/observability/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

// The open tabs are kept in the address and in session storage, so each test starts on a bare one.
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); window.sessionStorage.clear(); });

const percentiles = 'P95: 95 of 100 loads were this fast or faster. P50 is the middle one.';
const slowQueries = 'Only database queries that take 50 ms or longer are recorded.';
const traceId = 'a'.repeat(32);
const group = ({ name, label }: { name: string; label: string }): ObservabilityGroup =>
  ({ name, label, count: 1, failures: 0, p50Ms: 1, p90Ms: 1, p95Ms: 1, p99Ms: 1,
    slowest: [{ traceId, startedAt: 0, durationMs: 900, failed: true }] });

const summary = (status: Partial<ObservabilitySummary['status']> = {}): ObservabilitySummary => ({
  window: '24h', from: 0, to: 1, recording: true, truncated: false, groups: [],
  status: { lastRecordAt: null, records: 3, fileBytes: null, saveFailed: false, exporting: false, ...status } });

function open(value: ObservabilitySummary) {
  const { props } = testStudio();
  const observability = { summary: async () => ({ ok: true as const, value }),
    trace: async () => ({ ok: true as const, value: { traceId, truncated: false, spans: [] } }) };
  return render(createElement(ObservabilityPage, { api: { ...props.api, observability }, runtime: props.runtime }));
}

it('shows one quiet status line under the table, on a page without a card outline', async () => {
  const { container } = open(summary());
  const line = (await screen.findByText('Timing recording on')).parentElement!;
  expect(line.textContent).toBe('Timing recording onRecords kept 3');
  expect(line).toBe(container.querySelector('.observability-page')!.lastElementChild);
  expect(container.querySelector('.settings-card, dl')).toBeNull();
});

it('says loudly when saving fails, and names an outside service only when one is on', async () => {
  open(summary({ saveFailed: true, exporting: true }));
  expect(await screen.findByText('Problem saving')).toBeTruthy();
  expect(screen.getByText('Sending to an outside service')).toBeTruthy();
  expect(screen.queryByText('Timing recording on')).toBeNull();
});

it('offers the views as page tabs and the time range as a select beside Refresh', async () => {
  open(summary());
  expect(await screen.findByRole('tab', { name: 'Assistant runs' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Page-open attempts' })).toBeTruthy();
  const range = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Time range' });
  expect(range.value).toBe('24h');
  expect(range.closest('.observability-controls')!.contains(screen.getByRole('button', { name: 'Refresh' }))).toBe(true);
});

/** All views stay mounted, and a hidden panel has no accessible name, so a view's panel is found through its tab. */
const panel = ({ name }: { name: string }) => within(document.getElementById(screen.getByRole('tab', { name }).getAttribute('aria-controls')!)!);
const tip = ({ view, label }: { view: ReturnType<typeof panel>; label: string }) => view.queryByRole('button', { name: label, hidden: true });

it('keeps the percentile note beside Name, and says above the Database table which queries it holds', async () => {
  open({ ...summary(), groups: [group({ name: 'page.open', label: 'first-page' }), group({ name: 'db.query', label: 'read' })] });
  await screen.findByRole('table');
  const pages = panel({ name: 'Page-open attempts' });
  expect(pages.getByRole('columnheader', { name: 'Pages' })).toBeTruthy();
  const database = panel({ name: 'Database' });
  const header = within(database.getByRole('columnheader', { name: 'Name', hidden: true }));
  expect(header.getByRole('button', { name: percentiles, hidden: true })).toBeTruthy();
  expect(database.getByText(slowQueries)).toBeTruthy();
  expect(pages.queryByText(slowQueries)).toBeNull();
  expect(document.querySelector('.observability-warning')).toBeNull();
  expect(screen.queryByText(percentiles)).toBeNull();
  fireEvent.focus(tip({ view: pages, label: percentiles })!);
  expect(document.querySelector('.jini-ui-info-tip-bubble')!.textContent).toBe(percentiles);
});

it('keeps both notes when a view has no rows', async () => {
  open(summary());
  await screen.findByText('Timing recording on');
  const database = panel({ name: 'Database' });
  expect(database.getByText('Nothing has been timed in this range yet.')).toBeTruthy();
  expect(tip({ view: database, label: percentiles })).toBeTruthy();
  expect(database.getByText(slowQueries)).toBeTruthy();
  expect(panel({ name: 'Page-open attempts' }).queryByText(slowQueries)).toBeNull();
});

it('opens and closes the same trace from the Slowest list', async () => {
  open({ ...summary(), groups: [group({ name: 'page.open', label: 'first-page' })] });
  fireEvent.click(await screen.findByRole('button', { name: 'first-page' }));
  const entry = screen.getByRole('button', { name: /0\.9 s/ });
  expect(entry.textContent).toContain('Failed');
  const initiallyExpanded = entry.getAttribute('aria-expanded');
  fireEvent.click(entry);
  expect(await screen.findByRole('heading', { name: 'Steps' })).toBeTruthy();
  const expanded = entry.getAttribute('aria-expanded');
  fireEvent.click(entry);
  expect(screen.queryByRole('heading', { name: 'Steps' })).toBeNull();
  expect(initiallyExpanded).toBe('false');
  expect(expanded).toBe('true');
  expect(entry.getAttribute('aria-expanded')).toBe('false');
  expect(entry.hasAttribute('aria-pressed')).toBe(false);
});


it('reloads the same window when the observability port changes', async () => {
  const { props } = testStudio();
  const trace = async () => ({ ok: true as const, value: { traceId, truncated: false, spans: [] } });
  const api = { ...props.api, observability: { trace, summary: async () => ({ ok: true as const, value: summary({ records: 3 }) }) } };
  const view = render(createElement(ObservabilityPage, { api, runtime: props.runtime }));
  await screen.findByText('Records kept 3');
  const next = vi.fn(async () => ({ ok: true as const, value: summary({ records: 8 }) }));
  view.rerender(createElement(ObservabilityPage, { api: { ...api, observability: { trace, summary: next } }, runtime: props.runtime }));
  expect(screen.queryByText('Records kept 3')).toBeNull();
  await screen.findByText('Records kept 8');
  expect(next).toHaveBeenCalledOnce();
});

it('allows a retry after a rejected summary read', async () => {
  const { props } = testStudio();
  const observability = {
    summary: vi.fn(async () => ({ ok: true as const, value: summary() })).mockRejectedValueOnce(new Error('offline')),
    trace: async () => ({ ok: true as const, value: { traceId, truncated: false, spans: [] } }),
  };
  render(createElement(ObservabilityPage, { api: { ...props.api, observability }, runtime: props.runtime }));
  await screen.findByText('Could not load the timings.');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('Timing recording on');
  expect(observability.summary).toHaveBeenCalledTimes(2);
});

it('reports unavailable timings when the optional port is missing', () => {
  const { props } = testStudio();
  render(createElement(ObservabilityPage, { api: { ...props.api, observability: undefined }, runtime: props.runtime }));
  expect(screen.getByText('Could not load the timings.')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Observability' }).getAttribute('aria-busy')).toBe('false');
});

it('does not submit the previous selection to a new trace reader', async () => {
  const data = { ...summary(), groups: [group({ name: 'page.open', label: 'first-page' })] };
  const view = open(data);
  fireEvent.click(await screen.findByRole('button', { name: 'first-page' }));
  fireEvent.click(screen.getByRole('button', { name: /0\.9 s/ }));
  await screen.findByRole('heading', { name: 'Steps' });
  const { props } = testStudio();
  const trace = vi.fn(async () => ({ ok: true as const, value: { traceId, truncated: false, spans: [] } }));
  const observability = { trace, summary: async () => ({ ok: true as const, value: data }) };
  view.rerender(createElement(ObservabilityPage, { api: { ...props.api, observability }, runtime: props.runtime }));
  expect((await screen.findByRole('button', { name: 'first-page' })).getAttribute('aria-expanded')).toBe('false');
  expect(trace).not.toHaveBeenCalled();
});

it('opens the installed error and memory views through the diagnostics client', async () => {
  const { props } = testStudio();
  const fetch = vi.fn(async (_url: string) => Response.json({ rows: [], truncated: false }));
  const diagnostics = createObservabilityClient({ baseUrl: 'http://localhost/api/observability/data', fetch },
    { reads: ['readErrorGroups', 'readResourceSeries'] });
  render(createElement(ObservabilityPage, { api: { ...props.api, diagnostics }, runtime: props.runtime }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Errors' }));
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/data/errors?'), expect.anything());
  fireEvent.click(screen.getByRole('tab', { name: 'Resources' }));
  expect(await screen.findByText('No memory readings in this time range.')).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/data/resources/series?'), expect.anything());
});

it('opens only the chosen example when several of the slowest share one trace', async () => {
  const slowest = [0, 1, 2, 3, 4].map(startedAt => ({ traceId, startedAt, durationMs: 900, failed: false }));
  open({ ...summary(), groups: [{ ...group({ name: 'page.open', label: 'first-page' }), slowest }] });
  fireEvent.click(await screen.findByRole('button', { name: 'first-page' }));
  const entries = screen.getAllByRole('button', { name: /0\.9 s/ });
  fireEvent.click(entries[1]!);
  expect(await screen.findAllByRole('heading', { name: 'Steps' })).toHaveLength(1);
  expect(entries.map(entry => entry.getAttribute('aria-expanded'))).toEqual(['false', 'true', 'false', 'false', 'false']);
});

const spanRow = ({ index }: { index: number }) => ({ spanId: String(index).padStart(16, '0'), parentSpanId: null, name: 'db.query', label: 'select item',
  startedAt: index, durationMs: 1, outcome: 'ok' as const, failed: false, attributes: {} });

it('shows the first steps of a long trace and more on request', async () => {
  const { props } = testStudio();
  const spans = Array.from({ length: 60 }, (_, index) => spanRow({ index: index + 1 }));
  const observability = { trace: async () => ({ ok: true as const, value: { traceId, truncated: false, spans } }),
    summary: async () => ({ ok: true as const, value: { ...summary(), groups: [group({ name: 'page.open', label: 'first-page' })] } }) };
  render(createElement(ObservabilityPage, { api: { ...props.api, observability }, runtime: props.runtime }));
  fireEvent.click(await screen.findByRole('button', { name: 'first-page' }));
  fireEvent.click(screen.getByRole('button', { name: /0\.9 s/ }));
  await screen.findByRole('heading', { name: 'Steps' });
  const steps = () => document.querySelectorAll('.observability-waterfall > li').length;
  expect(steps()).toBe(50);
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  expect(steps()).toBe(60);
});

it('cuts a long table to its first rows and finds the rest by search', async () => {
  const groups = Array.from({ length: 25 }, (_, index) => group({ name: 'page.open', label: 'page-' + String(index + 1).padStart(2, '0') }));
  open({ ...summary(), groups });
  await screen.findByRole('button', { name: 'page-01' });
  expect(screen.queryByRole('button', { name: 'page-25' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  expect(screen.getByRole('button', { name: 'page-25' })).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), { target: { value: 'page-25' } });
  expect(screen.queryByRole('button', { name: 'page-01' })).toBeNull();
  expect(screen.getByRole('button', { name: 'page-25' })).toBeTruthy();
  expect(screen.queryByRole('combobox', { name: 'Status' })).toBeNull();
});

/** The shared page as the app opens it, over a client whose every read answers with no rows. */
function openShared({ reads, versions }: { reads: readonly ('readErrorGroups' | 'readResourceSeries' | 'readProductUsage' | 'readLaunches' | 'readTimings')[]; versions?: string[] }) {
  const { props } = testStudio();
  const diagnostics = createObservabilityClient({ baseUrl: 'http://localhost/api/observability/data',
    fetch: async request => Response.json(String(request).includes('/timings/launches')
      ? { launches: (versions ?? []).map(appVersion => ({ appVersion })), truncated: false }
      : { rows: [], truncated: false }) }, { reads: [...reads] });
  const read = vi.fn(async (_query: { window: string }) => ({ ok: true as const, value: summary() }));
  const observability = { summary: read, trace: async () => ({ ok: true as const, value: { traceId, truncated: false, spans: [] } }) };
  render(createElement(ObservabilityPage, { api: { ...props.api, diagnostics, observability }, runtime: props.runtime }));
  return { read };
}

const selected = async ({ name }: { name: string }) => (await screen.findByRole('tab', { name })).getAttribute('aria-selected');

it('opens the Details table that a saved address names', async () => {
  window.history.replaceState(null, '', '/observability?tab=database');
  openShared({ reads: ['readErrorGroups'] });
  expect(await selected({ name: 'Details' })).toBe('true');
  expect(await selected({ name: 'Database' })).toBe('true');
});

it('keeps the open tab of the shared page in the address', async () => {
  openShared({ reads: ['readErrorGroups'] });
  fireEvent.click(await screen.findByRole('tab', { name: 'Details' }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Jobs' }));
  expect(window.location.search).toContain('view=recorded-timings');
  expect(window.location.search).toContain('tab=jobs');
  fireEvent.click(screen.getByRole('tab', { name: 'Errors' }));
  expect(window.location.search).toBe('?view=errors');
});

it('gives Details the time range and Refresh of the page header, not a second pair', async () => {
  const { read } = openShared({ reads: ['readErrorGroups'] });
  fireEvent.click(await screen.findByRole('tab', { name: 'Details' }));
  await screen.findByRole('tab', { name: 'Assistant runs' });
  expect(screen.getAllByRole('combobox', { name: 'Time range' })).toHaveLength(1);
  expect(document.querySelector('.observability-controls')).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: 'Time range' }), { target: { value: '30d' } });
  await vi.waitFor(() => expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ window: '30d' })));
});

it('reads Overview and Details for the selected release', async () => {
  const { read } = openShared({ reads: ['readErrorGroups', 'readTimings', 'readLaunches'], versions: ['1.0.0', '2.0.0'] });
  expect(await selected({ name: 'Overview' })).toBe('true');
  fireEvent.change(await screen.findByRole('combobox', { name: 'Version' }), { target: { value: '2.0.0' } });
  await vi.waitFor(() => expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ window: '24h', appVersion: '2.0.0' })));
  read.mockClear();
  fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
  await vi.waitFor(() => expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ window: '24h', appVersion: '2.0.0' })));
});

it('uses the same unambiguous page names in Pages and Details', async () => {
  const { props } = testStudio();
  const groups = ['marketplace-plugins', 'addons-plugins'].map(label => group({ name: 'page.open', label }));
  const figure = { samples: 0, p50: null, p95: null };
  const diagnostics = createObservabilityClient({ baseUrl: 'http://localhost/api/observability/data', fetch: async () => Response.json({
    rows: groups.map(({ label: page }) => ({ page, views: 1, firstContentMs: figure, largestContentMs: figure,
      firstByteMs: figure, interactionDelayMs: figure, layoutShift: figure, lastSeenAt: 1 })), truncated: false,
  }) }, { reads: ['readPagePaintTotals'] });
  const observability = { summary: async () => ({ ok: true as const, value: { ...summary(), groups } }),
    trace: async () => ({ ok: true as const, value: { traceId, truncated: false, spans: [] } }) };
  render(createElement(ObservabilityPage, { api: { ...props.api, diagnostics, observability }, runtime: props.runtime }));

  expect(await screen.findByText('Plugins (Marketplace)')).toBeTruthy();
  expect(screen.getByText('Plugins (Add-ons)')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
  expect(await screen.findByText('Plugins (Marketplace)')).toBeTruthy();
  expect(screen.getByText('Plugins (Add-ons)')).toBeTruthy();
});

it('says which recording the Product usage tab is about', async () => {
  openShared({ reads: ['readProductUsage'] });
  fireEvent.click(await screen.findByRole('tab', { name: 'Product usage' }));
  expect(await screen.findByText(/saved on this computer for up to 60 days/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Usage data settings' }).getAttribute('href')).toBe('#settings?tab=usage-sharing');
});
