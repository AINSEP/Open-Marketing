import { describe, expect, it } from 'vitest';
import type { ObservabilityGroup, TraceSpan } from '@open-marketing/contracts';
import { duration, spanTitle, visibleGroups, waterfall } from '../src/pages/observability/model/observability.rules.js';

const group = (name: string, label: string, p95Ms: number): ObservabilityGroup =>
  ({ name, label, count: 1, failures: 0, p50Ms: 1, p90Ms: 1, p95Ms, p99Ms: p95Ms, slowest: [] });
const span = (spanId: string, parentSpanId: string | null, startedAt: number, durationMs: number): TraceSpan =>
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
  it('shows pages apart from actions, slowest first', () => {
    const groups = [group('page.open', 'a', 10), group('db.query', 'b', 90), group('page.open', 'c', 20)];
    expect(visibleGroups({ groups, view: 'pages', sort: 'p95Ms' }).map(item => item.label)).toEqual(['c', 'a']);
    expect(visibleGroups({ groups, view: 'actions', sort: 'p95Ms' }).map(item => item.label)).toEqual(['b']);
  });
  it('keeps the fixed label when a page has no sidebar name', () => {
    expect(spanTitle({ name: 'page.open', label: 'unknown-page', t: key => key })).toBe('unknown-page');
  });
  it('indents children under their parent and places bars within the trace', () => {
    const rows = waterfall({ spans: [span('child', 'root', 50, 50), span('root', null, 0, 100)] });
    expect(rows.map(row => [row.span.spanId, row.depth, row.left, row.width])).toEqual([['root', 0, 0, 100], ['child', 1, 50, 50]]);
  });
});
