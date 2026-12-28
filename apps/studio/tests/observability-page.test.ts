// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ObservabilityGroup, ObservabilitySummary } from '@open-marketing/contracts';
import { createObservabilityClient } from '@jini-ai/observability/client';
import { ObservabilityPage } from '../src/pages/observability/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

const percentiles = 'P95: 95 of 100 loads were this fast or faster. P50, P90 and P99 work the same way.';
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
  const line = (await screen.findByText('Recording on')).parentElement!;
  expect(line.textContent).toBe('Recording onRecords kept 3');
  expect(line).toBe(container.querySelector('.observability-page')!.lastElementChild);
  expect(container.querySelector('.settings-card, dl')).toBeNull();
});

it('says loudly when saving fails, and names an outside service only when one is on', async () => {
  open(summary({ saveFailed: true, exporting: true }));
  expect(await screen.findByText('Problem saving')).toBeTruthy();
  expect(screen.getByText('Sending to an outside service')).toBeTruthy();
  expect(screen.queryByText('Recording on')).toBeNull();
});

it('offers the views as page tabs and the time range as a select beside Refresh', async () => {
  open(summary());
  expect(await screen.findByRole('tab', { name: 'Assistant runs' })).toBeTruthy();
  const range = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Time range' });
  expect(range.value).toBe('24h');
  expect(range.closest('.observability-controls')!.contains(screen.getByRole('button', { name: 'Refresh' }))).toBe(true);
});

/** All views stay mounted, and a hidden panel has no accessible name, so a view's panel is found through its tab. */
const panel = ({ name }: { name: string }) => within(document.getElementById(screen.getByRole('tab', { name }).getAttribute('aria-controls')!)!);
const tip = ({ view, label }: { view: ReturnType<typeof panel>; label: string }) => view.queryByRole('button', { name: label, hidden: true });

it('keeps the notes as icons beside Name, the slow-query warning on Database only', async () => {
  open({ ...summary(), groups: [group({ name: 'page.open', label: 'first-page' }), group({ name: 'db.query', label: 'read' })] });
  await screen.findByRole('table');
  const pages = panel({ name: 'Pages' });
  const database = panel({ name: 'Database' });
  const header = within(database.getByRole('columnheader', { name: 'Name', hidden: true }));
  expect(header.getByRole('button', { name: percentiles, hidden: true })).toBeTruthy();
  expect(header.getByRole('button', { name: slowQueries, hidden: true })).toBeTruthy();
  expect(tip({ view: pages, label: slowQueries })).toBeNull();
  expect(screen.queryByText(percentiles)).toBeNull();
  fireEvent.focus(tip({ view: pages, label: percentiles })!);
  expect(document.querySelector('.jini-ui-info-tip-bubble')!.textContent).toBe(percentiles);
});

it('keeps both notes reachable when a view has no rows', async () => {
  open(summary());
  await screen.findByText('Recording on');
  const database = panel({ name: 'Database' });
  expect(database.getByText('Nothing has been timed in this range yet.')).toBeTruthy();
  expect(tip({ view: database, label: percentiles })).toBeTruthy();
  expect(tip({ view: database, label: slowQueries })).toBeTruthy();
  expect(tip({ view: panel({ name: 'Pages' }), label: slowQueries })).toBeNull();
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
  await screen.findByText('Recording on');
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
