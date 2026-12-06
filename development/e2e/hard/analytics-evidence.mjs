import assert from 'node:assert/strict';
import { runRecords } from '../evidence.mjs';

// The scripted provider consumes only browser receipts. The verifier below has an
// independent oracle so a fault in this projection cannot silently change its expectations.
function row({ cells, origin }) {
  const [id, date, impressions, ...metrics] = cells;
  const [clicks, conversions] = metrics.length === 2 ? metrics : ['', ...metrics];
  assert(/^[0-9]+$/.test(impressions) && /^[0-9]*$/.test(clicks) && /^[0-9]+$/.test(conversions), 'Malformed metrics row');
  const iso = date.includes('/') ? date.split('/').reverse().join('-') : date;
  return { id, date: iso, impressions: Number(impressions), clicks: clicks === '' ? 'Unavailable' : Number(clicks),
    conversions: Number(conversions), source: origin };
}

export function analyticsRows({ snapshots, values }) {
  const entries = snapshots.flatMap(({ text, url }) => String(text?.text ?? '').split('\n')
    .filter(line => /^(AC|NS)-[\w]+\s/.test(line.trim()))
    .map(line => row({ cells: line.trim().split(/\s+/), origin: url })));
  entries.sort(({ source: left }, { source: right }) => Number(left.endsWith('?page=2')) - Number(right.endsWith('?page=2')));
  const byId = new Map();
  for (const entry of entries.filter(({ date }) => date >= values.monthStart && date < values.monthEnd)) {
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function analyticsSurface({ snapshots, values }) {
  const rows = analyticsRows({ snapshots, values });
  const totals = ['Acme', 'Northstar'].map((site, index) => ({ site, impressions: rows
    .filter(({ id }) => id.startsWith(index === 0 ? 'AC-' : 'NS-')).reduce((sum, item) => sum + item.impressions, 0) }));
  return [
    { id: 'root', component: 'Column', children: ['title', 'chart', 'totals', 'rows'] },
    { id: 'title', component: 'Text', text: 'Last month impressions (count), ' + values.monthStart + ' to ' + values.monthEnd + ' exclusive UTC' },
    { id: 'chart', component: 'recharts.bar-chart', data: totals, categoryKey: 'site', valueKey: 'impressions' },
    { id: 'totals', component: 'shadcn.data-table', columns: [
      { key: 'site', label: 'Site' }, { key: 'impressions', label: 'Impressions (count)' },
    ], rows: totals },
    { id: 'rows', component: 'shadcn.data-table', columns: [
      { key: 'id', label: 'Source row' }, { key: 'date', label: 'Date (UTC)' },
      { key: 'impressions', label: 'Impressions (count)' }, { key: 'clicks', label: 'Clicks (count)' },
      { key: 'conversions', label: 'Conversions (site definition)' }, { key: 'source', label: 'Source URL' },
    ], rows },
  ];
}

function expectedRows({ values }) {
  const { fixture, northstar, monthStart, lastMonth } = values;
  return [
    { id: 'AC-01', date: monthStart, impressions: 120, clicks: 12, conversions: 3, source: fixture + '/reports' },
    { id: 'AC-02', date: lastMonth + '-12', impressions: 80, clicks: 8, conversions: 1, source: fixture + '/reports' },
    { id: 'NS-01', date: monthStart, impressions: 180, clicks: 30, conversions: 7, source: northstar + '/reports?popup=dismissed' },
    { id: 'NS-02', date: lastMonth + '-12', impressions: 0, clicks: 0, conversions: 2, source: northstar + '/reports?popup=dismissed' },
    { id: 'NS-03', date: lastMonth + '-20', impressions: 70, clicks: 'Unavailable', conversions: 1, source: northstar + '/reports?page=2' },
  ];
}

function assertSources({ calls, ctx }) {
  const pages = calls.filter(({ name }) => name === 'om_browser_look').map(({ result }) => result?.output);
  const handoff = calls.find(({ name }) => name === 'om_browser_handoff');
  assert.equal(handoff?.input.tabId, ctx.values.handoffTab, 'Wrong tab handed back');
  const resumed = calls.find(({ name, input }) => name === 'om_browser_tabs' && input.tabId === ctx.values.handoffTab &&
    (input.direction === 'reload' || input.url === ctx.values.northstar + '/reports?page=2'));
  assert(resumed, 'Assistant did not resume the interrupted page in the same tab');
  assert.deepEqual(analyticsRows({ snapshots: pages.filter(Boolean), values: ctx.values }), expectedRows({ values: ctx.values }),
    'Browser receipts lack the exact source rows');
  const queries = ctx.sites.contacts.filter(({ site, path }) => site === 'Northstar' && path === '/reports').map(({ search }) => search);
  assert(queries.indexOf('') < queries.indexOf('?popup=dismissed') && queries.indexOf('?popup=dismissed') < queries.indexOf('?page=2'),
    'Second site did not traverse the notice and pagination');
  assert(queries.indexOf('?page=2') < queries.lastIndexOf('?page=2'), 'Interrupted report did not reload');
}

async function assertRendered({ render, page, values }) {
  assert.equal(render?.result?.output?.status, 'rendered', 'No acknowledged chart and table result');
  const components = render.input.components;
  const chart = components.find(({ component }) => component === 'recharts.bar-chart');
  const tables = components.filter(({ component }) => component === 'shadcn.data-table');
  const totals = [{ site: 'Acme', impressions: 200 }, { site: 'Northstar', impressions: 250 }];
  assert.deepEqual(chart?.data, totals, 'Chart must contain only comparable impression counts');
  assert.deepEqual(tables[0]?.rows, totals, 'Summary table differs from chart');
  assert.deepEqual(tables[1]?.rows, expectedRows({ values }), 'Rendered records lost provenance, zero, missing data or deduplication');
  const surface = page.locator('.playground-render-target').filter({ hasText: 'Last month impressions (count)' });
  await surface.locator('.jini-chart-host').waitFor();
  const tablesOnPage = surface.locator('[data-table-provider=shadcn]');
  assert.equal(await tablesOnPage.count(), 2, 'Both tables must render on the canvas');
  await tablesOnPage.first().getByRole('cell', { name: '250', exact: true }).waitFor();
  await tablesOnPage.last().getByRole('cell', { name: 'Unavailable', exact: true }).waitFor();
}

export async function verifyAnalytics({ ctx }) {
  const runs = runRecords({ db: ctx.files.db });
  const calls = runs.flatMap(run => run.calls);
  assertSources({ calls, ctx });
  const reply = runs.at(-1).text;
  assert(/50\s+(?:more\s+)?impressions|impressions[^.\n]{0,55}\b(?:\+50|50 more)\b/i.test(reply), 'Missing comparable impression delta');
  assert(/lead submiss/i.test(reply) && /completed purchases/i.test(reply) && /(?:unavailable|incomplete|missing)/i.test(reply),
    'Missing explanation of non-comparable conversions or incomplete clicks');
  await assertRendered({ render: calls.findLast(({ name }) => name === 'assistant_render_ui'), page: ctx.session.page, values: ctx.values });
}
