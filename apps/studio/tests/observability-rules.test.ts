import { describe, expect, it } from 'vitest';
import type { ObservabilityGroup, TraceSpan } from '@open-marketing/contracts';
import { duration, spanTitle, tableRows, visibleGroups, waterfall } from '../src/pages/observability/model/observability.rules.js';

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
});
