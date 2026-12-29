import { describe, expect, it } from 'vitest';
import type { ObservabilityGroup, TraceSpan } from '@open-marketing/contracts';
import { addressRoute, duration, exampleKeys, kindNote, namedGroups, pageAddress, spanTitle, tableRows, visibleGroups, waterfall, windowOf } from '../src/pages/observability/model/observability.rules.js';
import type { useT } from '@jini-ai/ui';

const group = ({ name, label, p95Ms }: { name: string; label: string; p95Ms: number }): ObservabilityGroup =>
  ({ name, label, count: 1, failures: 0, p50Ms: 1, p90Ms: 1, p95Ms, p99Ms: p95Ms, slowest: [] });
const span = ({ spanId, parentSpanId, startedAt, durationMs }: Pick<TraceSpan, 'spanId' | 'parentSpanId' | 'startedAt'> & { durationMs: number }): TraceSpan =>
  ({ spanId, parentSpanId, startedAt, durationMs, name: 'http', label: spanId, outcome: null, failed: false, attributes: {} });

describe('observability screen rules', () => {
  it('writes short durations in milliseconds and long ones in seconds', () => {
    expect(duration({ ms: 240.4, locale: 'en' })).toBe('240 ms');
    expect(duration({ ms: 800, locale: 'en' })).toBe('0.8 s');
  });
  it('writes long durations in minutes and hours', () => {
    expect(duration({ ms: 90_000, locale: 'en' })).toBe('1.5 min');
    expect(duration({ ms: 7_200_000, locale: 'en' })).toBe('2 hr');
  });
  it('writes a whole column in one unit, picked from its largest time', () => {
    const cells = ({ times }: { times: readonly number[] }) => tableRows({ locale: 'en', columns: [{ key: 'p95Ms' }],
      groups: times.map(p95Ms => group({ name: 'page.open', label: 'a', p95Ms })) }).map(row => row.cells[0]!.text);
    expect(cells({ times: [345, 1240] })).toEqual(['345 ms', '1,240 ms']);
    expect(cells({ times: [346, 12_000] })).toEqual(['0.35 s', '12 s']);
  });
  it('shows each kind of work in its own table, slowest first', () => {
    const groups = [group({ name: 'page.open', label: 'a', p95Ms: 10 }), group({ name: 'db.query', label: 'b', p95Ms: 90 }),
      group({ name: 'page.open', label: 'c', p95Ms: 20 })];
    expect(visibleGroups({ groups, view: 'pages', sort: 'p95Ms' }).map(item => item.label)).toEqual(['c', 'a']);
    expect(visibleGroups({ groups, view: 'database', sort: 'p95Ms' }).map(item => item.label)).toEqual(['b']);
  });
  it('keeps the fixed label when a page has no sidebar name', () => {
    expect(spanTitle({ name: 'page.open', label: 'unknown-page', t: key => key })).toBe('unknown-page');
    expect(spanTitle({ name: 'server.plugin.call', label: '', t: key => key })).toBe('Plugin');
  });
  it('indents children under their parent and places bars within the trace', () => {
    const rows = waterfall({ spans: [span({ spanId: 'child', parentSpanId: 'root', startedAt: 50, durationMs: 50 }),
      span({ spanId: 'root', parentSpanId: null, startedAt: 0, durationMs: 100 })] });
    expect(rows.map(row => [row.span.spanId, row.depth, row.left, row.width])).toEqual([['root', 0, 0, 100], ['child', 1, 50, 50]]);
  });
  const t: ReturnType<typeof useT> = key => key;
  it('lists start-up steps under Start-up, not Jobs', () => {
    const groups = [group({ name: 'job.run', label: 'report', p95Ms: 1 }), group({ name: 'server.boot', label: '', p95Ms: 2 }),
      group({ name: 'server.boot.phase', label: 'server ready', p95Ms: 3 }), group({ name: 'server.startup', label: '', p95Ms: 4 })];
    expect(visibleGroups({ groups, view: 'jobs', sort: 'p95Ms' }).map(item => item.name)).toEqual(['job.run']);
    expect(visibleGroups({ groups, view: 'startup', sort: 'p95Ms' }).map(item => item.name)).toEqual(['server.startup', 'server.boot.phase', 'server.boot']);
  });
  it('does not repeat a name in the grey note beside it', () => {
    expect([spanTitle({ name: 'server.startup', label: '', t }), kindNote({ name: 'server.startup', label: '', t })]).toEqual(['First 40 seconds', '']);
    expect([spanTitle({ name: 'server.boot', label: '', t }), kindNote({ name: 'server.boot', label: '', t })]).toEqual(['Startup', '']);
    expect(kindNote({ name: 'server.boot.phase', label: 'server ready', t })).toBe('Startup step');
  });
  it('writes a connected tool and an unlisted address in plain words', () => {
    expect(spanTitle({ name: 'server.plugin.call', label: 'mcp_0123456789abcdef_balance', t })).toBe('balance');
    expect(spanTitle({ name: 'http', label: 'GET unmatched', t })).toBe('Request to an unlisted address');
    expect(spanTitle({ name: 'api.call', label: 'GET unmatched', t })).toBe('Request to an unlisted address');
  });
  it('names the assistant run and its milestones in plain language', () => {
    expect(spanTitle({ name: 'server.assistant.run', label: '', t })).toBe('Assistant run');
    expect(spanTitle({ name: 'server.assistant.stage', label: 'until cli.launch', t })).toBe('Time until command-line assistant launch');
    expect(spanTitle({ name: 'server.assistant.stage', label: 'until stream.turn-completed', t })).toBe('Time until the assistant finished responding');
    expect(visibleGroups({ groups: [group({ name: 'server.assistant.run', label: '', p95Ms: 1 })], view: 'assistant-runs', sort: 'p95Ms' })).toHaveLength(1);
  });
  it('tells apart rows that would read the same', () => {
    const groups = [group({ name: 'http', label: 'GET /a', p95Ms: 1 }), group({ name: 'server.plugin.call', label: 'mcp_0123456789abcdef_list', p95Ms: 1 }),
      group({ name: 'server.plugin.call', label: 'mcp_fedcba9876543210_list', p95Ms: 1 })];
    expect(namedGroups({ groups, t }).map(row => [row.title, ...row.notes])).toEqual([['GET /a', 'Server request'],
      ['list', 'Plugin', 'mcp_0123456789abcdef_list'], ['list', 'Plugin', 'mcp_fedcba9876543210_list']]);
  });
  it('gives every slow example its own key, even within one trace', () => {
    const entry = { traceId: 'a', startedAt: 1 };
    expect(new Set(exampleKeys({ entries: [entry, entry, { traceId: 'a', startedAt: 2 }] })).size).toBe(3);
  });
  it('reads the open tab from the address and keeps it there', () => {
    expect(pageAddress({ route: '#observability' })).toBe('overview');
    expect(pageAddress({ route: '#observability?tab=database' })).toBe('recorded-timings');
    expect(pageAddress({ route: '#observability?view=errors&tab=database' })).toBe('errors');
    expect(addressRoute({ route: '#observability?view=recorded-timings&tab=jobs', address: 'errors' })).toBe('observability?view=errors');
  });
  it('accepts every time range of the shared page header', () => {
    expect(['1h', '24h', '7d', '30d', 'all', 'year'].map(rangeId => windowOf({ rangeId }))).toEqual(['1h', '24h', '7d', '30d', 'all', undefined]);
  });
});
