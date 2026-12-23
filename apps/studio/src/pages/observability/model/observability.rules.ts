/** Pure shaping of the observability answers: page names, sort order, durations and the waterfall. */
import type { useT } from '@jini-ai/ui';
import type { ObservabilityGroup, TraceSpan } from '@open-marketing/contracts';
import { pageLabel } from '../../../shared/observability/index.js';
import { ROUTES } from '../../../shared/navigation/index.js';

export type View = 'pages' | 'requests' | 'database' | 'jobs' | 'assistant-runs';
export type SortKey = 'p50Ms' | 'p90Ms' | 'p95Ms' | 'p99Ms' | 'count' | 'failures';
export interface WaterfallRow { readonly span: TraceSpan; readonly depth: number; readonly left: number; readonly width: number }

/** The sidebar names, keyed the way `page.open` labels pages. */
const pageNames = new Map(Object.entries(ROUTES).map(([route, page]) => [pageLabel({ page: route }), page.label]));

const kinds: Readonly<Record<string, string>> = {
  'page.open': 'Page load', 'api.call': 'App request', http: 'Server request', 'server.tool.call': 'Assistant action',
  'server.tool.step': 'Before an assistant action', 'server.plugin.call': 'Plugin', 'db.query': 'Database', 'outbound.call': 'Outside service', 'server.boot': 'Startup',
  'server.boot.phase': 'Startup step', 'server.assistant.stage': 'Startup step', 'job.run': 'Background task', 'agent.run': 'AI run',
};

/** Translation key of the kind of work a span measured. */
export function kindName(required: { name: string }): string { return kinds[required.name] ?? required.name; }

/** A page shows its sidebar name (translated); everything else its fixed label, or its kind when none was recorded. */
export function spanTitle(required: { name: string; label: string; t: ReturnType<typeof useT> }): string {
  const page = required.name === 'page.open' ? pageNames.get(required.label) : undefined;
  return page || !required.label ? required.t(page ?? kindName(required)) : required.label;
}

export function groupKey(required: { group: ObservabilityGroup }): string { return required.group.name + ' ' + required.group.label; }

/** Which table each kind of span belongs to; anything else is a request. */
const views: Readonly<Record<string, View>> = {
  'page.open': 'pages', 'db.query': 'database', 'job.run': 'jobs', 'server.boot': 'jobs', 'server.boot.phase': 'jobs',
  'agent.run': 'assistant-runs', 'server.tool.call': 'assistant-runs', 'server.tool.step': 'assistant-runs', 'server.plugin.call': 'assistant-runs',
  'server.assistant.stage': 'assistant-runs',
};

/** The groups of one table, largest value of the chosen column first. */
export function visibleGroups(required: { groups: readonly ObservabilityGroup[]; view: View; sort: SortKey }): ObservabilityGroup[] {
  return required.groups.filter(group => (views[group.name] ?? 'requests') === required.view)
    .sort((first, second) => second[required.sort] - first[required.sort]);
}

export interface TableRow { readonly group: ObservabilityGroup; readonly cells: readonly { readonly key: SortKey; readonly text: string }[] }

/** The table rows with their value cells, in the order the columns are given. */
export function tableRows(required: { groups: readonly ObservabilityGroup[]; columns: readonly { readonly key: SortKey }[]; locale: string }): TableRow[] {
  const { groups, columns, locale } = required;
  const largest = new Map(columns.map(({ key }) => [key, Math.max(...groups.map(group => group[key]))]));
  return groups.map(group => ({ group, cells: columns.map(({ key }) => ({ key, text: key === 'count' || key === 'failures'
    ? group[key].toLocaleString(locale) : columnDuration({ ms: group[key], largest: largest.get(key)!, locale }) })) }));
}

const columnScales = [{ from: 36_000_000, size: 3_600_000, unit: 'hour' }, { from: 600_000, size: 60_000, unit: 'minute' },
  { from: 10_000, size: 1000, unit: 'second' }] as const;

/** One unit for a whole column, picked from its largest time, so its values compare: milliseconds under 10 s,
 * then seconds, minutes from 10 min and hours from 10 h. */
export function columnDuration(required: { ms: number; largest: number; locale: string }): string {
  const { size, unit } = columnScales.find(({ from }) => required.largest >= from) ?? { size: 1, unit: 'millisecond' as const };
  const value = required.ms / size;
  // A value far below the column's unit keeps two digits, so it never reads as zero.
  const digits = size > 1 && value < 1 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: size > 1 ? 1 : 0 };
  if (unit === 'hour' || unit === 'minute') return new Intl.NumberFormat(required.locale, { style: 'unit', unit, unitDisplay: 'short', ...digits }).format(value);
  return new Intl.NumberFormat(required.locale, digits).format(value) + (unit === 'second' ? ' s' : ' ms');
}

/** A file size in megabytes, to one decimal. */
export function megabytes(required: { bytes: number; locale: string }): string {
  return new Intl.NumberFormat(required.locale, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 }).format(required.bytes / 1_000_000);
}

const longUnits = [['hour', 3_600_000], ['minute', 60_000]] as const;

/** Under half a second in milliseconds ("240 ms"), then seconds ("0.8 s"), minutes from 60 s, hours from 60 min. */
export function duration(required: { ms: number; locale: string }): string {
  const long = longUnits.find(([, size]) => required.ms >= size);
  if (long) return new Intl.NumberFormat(required.locale, { style: 'unit', unit: long[0], unitDisplay: 'short', maximumFractionDigits: 1 })
    .format(required.ms / long[1]);
  const short = required.ms < 500;
  const value = new Intl.NumberFormat(required.locale, { maximumFractionDigits: short ? 0 : 1 }).format(short ? required.ms : required.ms / 1000);
  return value + (short ? ' ms' : ' s'); // SI symbols read the same in every language; Intl spells seconds "sec".
}

/** Spans in call order, each under its parent, with its bar as percentages of the whole trace.
 * @complexity O(n log n), n <= 500 spans. */
export function waterfall(required: { spans: readonly TraceSpan[] }): WaterfallRow[] {
  const spans = [...required.spans].sort((first, second) => first.startedAt - second.startedAt);
  const known = new Set(spans.map(span => span.spanId));
  const children = new Map<string, TraceSpan[]>();
  for (const span of spans) {
    const parent = span.parentSpanId && known.has(span.parentSpanId) ? span.parentSpanId : '';
    children.set(parent, [...(children.get(parent) ?? []), span]);
  }
  const from = spans[0]?.startedAt ?? 0;
  const total = Math.max(1, ...spans.map(span => span.startedAt - from + (span.durationMs ?? 0)));
  const rows: WaterfallRow[] = [];
  const pending = (children.get('') ?? []).map(span => ({ span, depth: 0 })).reverse();
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { span, depth } = next;
    rows.push({ span, depth, left: (span.startedAt - from) / total * 100, width: (span.durationMs ?? 0) / total * 100 });
    pending.push(...(children.get(span.spanId) ?? []).map(child => ({ span: child, depth: depth + 1 })).reverse());
    children.delete(span.spanId); // A parent cycle in bad data is drawn once.
  }
  return rows;
}
