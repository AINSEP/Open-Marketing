/** Pure shaping of the observability answers: page names, sort order, durations and the waterfall. */
import type { useT } from '@jini-ai/ui';
import { observabilityWindowSchema, type ObservabilityGroup, type ObservabilityWindow, type TraceSpan } from '@open-marketing/contracts';
import { pageLabel } from '../../../shared/observability/index.js';
import { ROUTES } from '../../../shared/navigation/index.js';

export type View = 'pages' | 'requests' | 'database' | 'jobs' | 'startup' | 'assistant-runs';
export type SortKey = 'p50Ms' | 'p95Ms' | 'count' | 'failures';
export interface WaterfallRow { readonly span: TraceSpan; readonly depth: number; readonly left: number; readonly width: number }

/** The sidebar names, keyed the way `page.open` labels pages. */
const pageNames = new Map(Object.entries(ROUTES).map(([route, page]) => [pageLabel({ page: route }), page.label]));

const kinds: Readonly<Record<string, string>> = {
  'page.open': 'Page load', 'api.call': 'App request', http: 'Server request', 'server.tool.call': 'Assistant action',
  'server.tool.step': 'Before an assistant action', 'server.plugin.call': 'Plugin', 'db.query': 'Database', 'outbound.call': 'Outside service', 'server.boot': 'Startup',
  'server.boot.phase': 'Startup step', 'server.startup': 'First 40 seconds', 'server.assistant.run': 'Assistant run', 'server.assistant.stage': 'Assistant milestone', 'job.run': 'Background task', 'agent.run': 'AI run',
};

/** Translation key of the kind of work a span measured. */
export function kindName(required: { name: string }): string { return kinds[required.name] ?? required.name; }

/** A connected service's tool is stored under a prefix made for that connection; its own name is what reads. */
const connectionPrefix = /^(?:mcp_[0-9a-f]{16}_|io\.github\.ainsep\.openmarketing\.[0-9a-f]{16}\.)/u;
const plainLabels = new Map([
  ['cli.launch', 'Launch the command-line assistant'],
  ['stream.turn-completed', 'Assistant finished responding'],
  ['until cli.launch', 'Time until command-line assistant launch'],
  ['until stream.first-event', 'Time until the first assistant event'],
  ['until stream.first-thinking', 'Time until the assistant started thinking'],
  ['until stream.first-tool', 'Time until the assistant first called a tool'],
  ['until stream.first-text', 'Time until the assistant started responding'],
  ['until stream.turn-completed', 'Time until the assistant finished responding'],
]);

function plainLabel(required: { name: string; label: string; t: ReturnType<typeof useT> }): string {
  const { name, label, t } = required;
  if ((name === 'http' || name === 'api.call') && label.endsWith(' unmatched')) return t('Request to an unlisted address');
  const plain = plainLabels.get(label);
  return plain ? t(plain) : label.replace(connectionPrefix, '');
}

/** A page shows its sidebar name (translated); everything else its label in plain words, or its kind when none was recorded. */
export function spanTitle(required: { name: string; label: string; t: ReturnType<typeof useT> }): string {
  const page = required.name === 'page.open' ? pageNames.get(required.label) : undefined;
  return page || !required.label ? required.t(page ?? kindName(required)) : plainLabel(required);
}

/** The grey words beside a name: its kind, unless the name already says it. A page's kind is its table's. */
export function kindNote(required: { name: string; label: string; t: ReturnType<typeof useT> }): string {
  const kind = required.name === 'page.open' ? '' : required.t(kindName(required));
  return kind === spanTitle(required) ? '' : kind;
}

export function groupKey(required: { group: ObservabilityGroup }): string { return required.group.name + ' ' + required.group.label; }

export interface NamedGroup { readonly group: ObservabilityGroup; readonly title: string; readonly notes: readonly string[] }

/** Each row's name and grey notes. Rows that would read the same also show the label they are stored under. */
export function namedGroups(required: { groups: readonly ObservabilityGroup[]; t: ReturnType<typeof useT> }): NamedGroup[] {
  const named = required.groups.map(group => {
    const span = { name: group.name, label: group.label, t: required.t };
    const title = spanTitle(span);
    const note = kindNote(span);
    return { group, title, note, shown: title + '\n' + note };
  });
  const counts = new Map<string, number>();
  for (const { shown } of named) counts.set(shown, (counts.get(shown) ?? 0) + 1);
  return named.map(({ group, title, note, shown }) => ({ group, title,
    notes: [note, counts.get(shown)! > 1 ? group.label : ''].filter(Boolean) }));
}

/** One key per example. Several of one group can come from the same trace, so the trace ID alone is not one. */
export function exampleKeys(required: { entries: readonly { readonly traceId: string; readonly startedAt: number }[] }): string[] {
  const seen = new Map<string, number>();
  return required.entries.map(({ traceId, startedAt }) => {
    const moment = traceId + ' ' + startedAt;
    const earlier = seen.get(moment) ?? 0;
    seen.set(moment, earlier + 1);
    return moment + ' ' + earlier;
  });
}

/** Slow examples with their keys, in the order given. */
export function keyedExamples<T extends { readonly traceId: string; readonly startedAt: number }>(required: { entries: readonly T[] }): { id: string; entry: T }[] {
  return exampleKeys(required).map((id, index) => ({ id, entry: required.entries[index]! }));
}

/** Rows and steps shown at once; "Show more" adds as many again. */
export const rowsAtOnce = 20;
export const stepsAtOnce = 50;

/** The Details views a `?tab=` address can name. */
const detailViews: readonly string[] = ['pages', 'requests', 'database', 'jobs', 'startup', 'assistant-runs'] satisfies View[];
export const detailsAddress = 'recorded-timings';

/** The tab of the shared page a route asks for: `view` names it, and `tab` alone names a table under Details. */
export function pageAddress(required: { route: string }): string {
  const query = new URLSearchParams(required.route.split('?')[1]);
  return query.get('view') ?? (detailViews.includes(query.get('tab') ?? '') ? detailsAddress : 'overview');
}

/** The route that keeps the open tab. `tab` belongs to Details, so another tab drops it. */
export function addressRoute(required: { route: string; address: string }): string {
  const query = new URLSearchParams(required.route.split('?')[1]);
  query.set('view', required.address);
  if (required.address !== detailsAddress) query.delete('tab');
  return 'observability?' + query.toString();
}

/** The read window for a range chosen in the shared page's header; undefined for one the timings do not have. */
export function windowOf(required: { rangeId: string | undefined }): ObservabilityWindow | undefined {
  return observabilityWindowSchema.safeParse(required.rangeId).data;
}

/** Which table each kind of span belongs to; anything else is a request. */
const views: Readonly<Record<string, View>> = {
  'page.open': 'pages', 'db.query': 'database', 'job.run': 'jobs', 'server.boot': 'startup', 'server.boot.phase': 'startup', 'server.startup': 'startup',
  'agent.run': 'assistant-runs', 'server.tool.call': 'assistant-runs', 'server.tool.step': 'assistant-runs', 'server.plugin.call': 'assistant-runs',
  'server.assistant.stage': 'assistant-runs', 'server.assistant.run': 'assistant-runs',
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

export type NamedRow = NamedGroup & TableRow;

/** A table's rows with their names and values. Values share one unit per column over all of them, so a search does not change them. */
export function namedRows(required: { groups: readonly ObservabilityGroup[]; columns: readonly { readonly key: SortKey }[]; locale: string;
  t: ReturnType<typeof useT> }): NamedRow[] {
  const values = tableRows(required);
  return namedGroups(required).map((named, index) => ({ ...named, cells: values[index]!.cells }));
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
