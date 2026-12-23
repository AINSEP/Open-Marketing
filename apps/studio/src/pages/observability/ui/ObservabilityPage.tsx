import { createContext, use } from 'react';
import type { CSSProperties } from 'react';
import { IconButton, Notice, Spinner } from '@jini-ai/ui-kit/react';
import { RemixIcon, useI18n, useT } from '@jini-ai/ui';
import type { ObservabilityGroup, ObservabilitySummary, TraceDetail } from '@open-marketing/contracts';
import { RetryButton } from '../../../shared/ui/RetryButton.js';
import { useObservability, type ObservabilityHost, type ObservabilityModel } from '../model/observability.hooks.js';
import { duration, groupKey, kindName, megabytes, rowCells, spanTitle, visibleGroups, waterfall, type SortKey, type View, type WaterfallRow } from '../model/observability.rules.js';
import './observability.css';

const ModelContext = createContext<ObservabilityModel | null>(null);
const windows = [{ value: '1h', label: 'Last hour' }, { value: '24h', label: 'Last 24 hours' }, { value: '7d', label: 'Last 7 days' }] as const;
const views: readonly { value: View; label: string }[] = [{ value: 'pages', label: 'Pages' }, { value: 'requests', label: 'Requests' },
  { value: 'database', label: 'Database' }, { value: 'jobs', label: 'Jobs' }, { value: 'assistant-runs', label: 'Assistant runs' }];
type Column = { readonly key: SortKey; readonly name: string; readonly label?: string };
/** Percentile names are the same in every language; only the other two columns are translated. */
const columns: readonly Column[] = [
  { key: 'p50Ms', name: 'P50' }, { key: 'p90Ms', name: 'P90' }, { key: 'p95Ms', name: 'P95' }, { key: 'p99Ms', name: 'P99' },
  { key: 'count', name: 'count', label: 'Count' }, { key: 'failures', name: 'failures', label: 'Failures' }];

/** How long pages and actions take on this computer, down to one request's waterfall. */
export function ObservabilityPage(props: ObservabilityHost) {
  const t = useT();
  const model = useObservability(props);
  const { summary } = model;
  return <ModelContext value={model}>
    <section className="observability-page" aria-label={t('Observability')} aria-busy={summary.loading}>
      {summary.value && <Alerts summary={summary.value} />}
      <Toolbar />
      <p className="observability-help">{t('P95: 95 of 100 loads were this fast or faster. P50, P90 and P99 work the same way.')}</p>
      {summary.failed && <><p role="alert">{t('Could not load the timings.')}</p><RetryButton onRetry={summary.retry} /></>}
      {summary.loading && !summary.value && <Spinner label={t('Loading timings…')} />}
      <ViewTable />
      {summary.value && <StatusLine summary={summary.value} />}
    </section>
  </ModelContext>;
}

function ViewChoice({ value, label }: (typeof views)[number]) {
  const t = useT();
  const model = use(ModelContext)!;
  return <button type="button" data-value={value} aria-pressed={model.view === value} onClick={model.chooseView}>{t(label)}</button>;
}
const viewChoice = (choice: (typeof views)[number]) => <ViewChoice key={choice.value} {...choice} />;

function WindowChoice({ value, label }: (typeof windows)[number]) {
  const t = useT();
  const model = use(ModelContext)!;
  return <button type="button" data-value={value} aria-pressed={model.window === value} onClick={model.chooseWindow}>{t(label)}</button>;
}
const windowChoice = (choice: (typeof windows)[number]) => <WindowChoice key={choice.value} {...choice} />;

function ColumnHeader({ column }: { column: Column }) {
  const t = useT();
  const model = use(ModelContext)!;
  return <th scope="col" aria-sort={model.sort === column.key ? 'descending' : 'none'}>
    <button type="button" data-value={column.key} onClick={model.chooseSort}>{column.label ? t(column.label) : column.name}</button></th>;
}
const columnHeader = (column: Column) => <ColumnHeader key={column.key} column={column} />;
const groupRows = (group: ObservabilityGroup) => <GroupRows key={groupKey({ group })} group={group} />;
const valueCell = (cell: { key: SortKey; text: string }) => <td key={cell.key}>{cell.text}</td>;
const slowestEntry = (entry: ObservabilityGroup['slowest'][number]) => <SlowestEntry key={entry.traceId + entry.startedAt} entry={entry} />;
const waterfallStep = (row: WaterfallRow) => <Step key={row.span.spanId} row={row} />;

function Toolbar() {
  const t = useT();
  const model = use(ModelContext)!;
  return <div className="observability-toolbar">
    <div className="observability-choices" role="group" aria-label={t('Show')}>{views.map(viewChoice)}</div>
    <div className="observability-choices" role="group" aria-label={t('Time range')}>{windows.map(windowChoice)}</div>
    <IconButton variant="ghost" className="om-icon-button" label={t('Refresh')} onPress={model.summary.retry} agentHandle="observability-refresh"><RemixIcon name="refresh-line" size={18} /></IconButton>
  </div>;
}

/** Trouble is said loudly, above everything, so an empty table never reads as all fine. */
function Alerts({ summary }: { summary: ObservabilitySummary }) {
  const t = useT();
  return <>
    {!summary.recording && <Notice tone="danger">{t('Timings are not being recorded right now.')}</Notice>}
    {summary.recording && summary.status.saveFailed && <Notice tone="danger">{t('Problem saving')}</Notice>}
    {summary.truncated && <p className="observability-help">{t('There is more data than can be shown. Choose a shorter time range.')}</p>}
  </>;
}

/** One quiet line under the table: whether timing is kept, and how much there is. */
function StatusLine({ summary }: { summary: ObservabilitySummary }) {
  const { t, locale } = useI18n();
  const { status, recording } = summary;
  const times = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return <p className="observability-status">
    {recording && !status.saveFailed && <span>{t('Recording on')}</span>}
    {status.lastRecordAt !== null && <span>{t('Last record')} {times.format(status.lastRecordAt)}</span>}
    {recording && <span>{t('Records kept')} {status.records.toLocaleString(locale)}</span>}
    {status.fileBytes !== null && <span>{megabytes({ bytes: status.fileBytes, locale })}</span>}
    {status.exporting && <span>{t('Sending to an outside service')}</span>}
  </p>;
}

function ViewTable() {
  const t = useT();
  const model = use(ModelContext)!;
  const summary = model.summary.value;
  if (!summary) return null;
  const groups = visibleGroups({ groups: summary.groups, view: model.view, sort: model.sort });
  return <>
    {model.view === 'database' && <p className="observability-help">{t('Only database queries that take 50 ms or longer are recorded.')}</p>}
    {groups.length > 0 && <GroupTable groups={groups} />}
    {groups.length === 0 && summary.recording && <p>{t('Nothing has been timed in this range yet.')}</p>}
  </>;
}

function GroupTable({ groups }: { groups: readonly ObservabilityGroup[] }) {
  const t = useT();
  return <div className="observability-scroll"><table className="observability-table">
    <thead><tr>
      <th scope="col">{t('Name')}</th>
      {columns.map(columnHeader)}
    </tr></thead>
    <tbody>{groups.map(groupRows)}</tbody>
  </table></div>;
}

function GroupRows({ group }: { group: ObservabilityGroup }) {
  const { t, locale } = useI18n();
  const model = use(ModelContext)!;
  const key = groupKey({ group });
  const open = model.group === key;
  return <>
    <tr>
      <th scope="row"><button type="button" data-value={key} aria-expanded={open} onClick={model.chooseGroup}>
        <RemixIcon name={open ? 'arrow-down-s-line' : 'arrow-right-s-line'} size={16} />{spanTitle({ name: group.name, label: group.label, t })}
      </button>{group.name !== 'page.open' && <span className="observability-kind">{t(kindName(group))}</span>}</th>
      {rowCells({ group, columns, locale }).map(valueCell)}
    </tr>
    {open && <tr><td colSpan={columns.length + 1}><Slowest group={group} /></td></tr>}
  </>;
}

function Slowest({ group }: { group: ObservabilityGroup }) {
  const t = useT();
  const model = use(ModelContext)!;
  return <div className="observability-detail">
    <h4>{t('Slowest')}</h4>
    <ul className="observability-slowest">{group.slowest.map(slowestEntry)}</ul>
    {model.traceId && <Trace />}
  </div>;
}

function SlowestEntry({ entry }: { entry: ObservabilityGroup['slowest'][number] }) {
  const { t, locale } = useI18n();
  const model = use(ModelContext)!;
  const times = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
  return <li>
    <button type="button" data-value={entry.traceId} aria-pressed={model.traceId === entry.traceId} onClick={model.chooseTrace}>
      <span>{times.format(entry.startedAt)}</span><strong>{duration({ ms: entry.durationMs, locale })}</strong>
      {entry.failed && <span className="observability-failed">{t('Failed')}</span>}
    </button></li>;
}

function Trace() {
  const t = useT();
  const { trace, copied, copyTraceId } = use(ModelContext)!;
  if (trace.failed) return <><p role="alert">{t('Could not load this trace.')}</p><RetryButton onRetry={trace.retry} /></>;
  if (!trace.value) return <Spinner label={t('Loading trace…')} />;
  return <div aria-busy={trace.loading}>
    <div className="observability-toolbar">
      <h4>{t('Steps')}</h4>
      <IconButton variant="ghost" className="om-icon-button" label={copied ? t('Copied') : t('Copy trace ID')} onPress={copyTraceId} agentHandle="observability-copy-trace">
        <RemixIcon name={copied ? 'check-line' : 'file-copy-line'} size={18} /></IconButton>
    </div>
    <Waterfall detail={trace.value} />
  </div>;
}

function Waterfall({ detail }: { detail: TraceDetail }) {
  const t = useT();
  return <>
    {detail.truncated && <p className="observability-help">{t('Only the first steps are shown.')}</p>}
    <ol className="observability-waterfall">{waterfall(detail).map(waterfallStep)}</ol>
  </>;
}

function Step({ row }: { row: WaterfallRow }) {
  const { t, locale } = useI18n();
  const { span } = row;
  const bar = { '--observability-left': row.left + '%', '--observability-width': row.width + '%', '--observability-depth': row.depth } as CSSProperties;
  return <li style={bar} data-failed={span.failed}>
    <span className="observability-step-name">{spanTitle({ name: span.name, label: span.label, t })}
      <span className="observability-kind">{t(kindName(span))}</span></span>
    <span className="observability-track" aria-hidden="true"><span /></span>
    <span className="observability-step-time">{span.durationMs === null ? t('Unfinished') : duration({ ms: span.durationMs, locale })}
      {span.failed && <span className="observability-failed">{t('Failed')}</span>}</span>
  </li>;
}
