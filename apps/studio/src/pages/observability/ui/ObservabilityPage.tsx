import { ObservabilityPage as DiagnosticsModule } from '@jini-ai/observability/react';
import '@jini-ai/observability/react/styles.css';
import { createContext, use, useMemo } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { IconButton, Notice, Select, Spinner } from '@jini-ai/ui-kit/react';
import { RemixIcon, useI18n, useT } from '@jini-ai/ui';
import { InfoTip } from '@jini-ai/ui/admin-widgets';
import type { ObservabilityAddedTab } from '@jini-ai/core/contracts/observability-module';
import type { ObservabilityGroup, ObservabilitySummary, TraceDetail } from '@open-marketing/contracts';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { PageTabs } from '../../../shared/ui/PageTabs.js';
import { useObservability, type ObservabilityHost, type ObservabilityModel } from '../model/observability.hooks.js';
import { duration, groupKey, kindName, megabytes, spanTitle, tableRows, visibleGroups, waterfall, type SortKey, type TableRow, type View, type WaterfallRow } from '../model/observability.rules.js';
import './observability.css';

const ModelContext = createContext<ObservabilityModel | null>(null);
type Column = { readonly key: SortKey; readonly name: string; readonly label?: string };
/** Percentile names are the same in every language; only the other two columns are translated. */
const columns: readonly Column[] = [
  { key: 'p50Ms', name: 'P50' }, { key: 'p90Ms', name: 'P90' }, { key: 'p95Ms', name: 'P95' }, { key: 'p99Ms', name: 'P99' },
  { key: 'count', name: 'count', label: 'Count' }, { key: 'failures', name: 'failures', label: 'Failures' }];

/** How long pages and actions take on this computer, down to one request's waterfall. */
const DiagnosticHost = createContext<ObservabilityHost | null>(null);

function HostRecordingStatus() {
  return <RecordingStatus {...use(DiagnosticHost)!} />;
}

function HostTimingDetails() {
  return <TimingDetails {...use(DiagnosticHost)!} />;
}

const recordingPanels = [{ tab: 'overview', id: 'recording-status', Panel: HostRecordingStatus }];

export function ObservabilityPage(props: ObservabilityHost) {
  const { locale, t } = useI18n();
  const data = props.api.diagnostics;
  const host = useMemo(() => ({ api: props.api, runtime: props.runtime }), [props.api, props.runtime]);
  const addedTabs: readonly ObservabilityAddedTab<ReactNode>[] = [
    { id: 'recorded-timings', label: t('Details'), panels: [{ id: 'recorded-timings', Panel: HostTimingDetails }] },
  ];
  if (!data) return <TimingDetails {...host} />;
  return <DiagnosticHost value={host}>
    <section aria-label={t('Diagnostics')}>
      <DiagnosticsModule data={data} locale={locale} slots={{ translate: t }} addedPanels={recordingPanels} addedTabs={addedTabs} />
    </section>
  </DiagnosticHost>;
}

function RecordingStatus(props: ObservabilityHost) {
  const model = useObservability(props);
  const { summary } = model;
  return <ModelContext value={model}>
    <LoadState />
    {summary.value && <><Alerts summary={summary.value} /><StatusLine summary={summary.value} /></>}
  </ModelContext>;
}

function TimingDetails(props: ObservabilityHost) {
  const t = useT();
  const model = useObservability(props);
  const { summary } = model;
  return <ModelContext value={model}>
    <section className="observability-page" aria-label={t('Diagnostics')} aria-busy={summary.loading}>
      {summary.value && <Alerts summary={summary.value} />}
      <PageTabs page="observability" toolbar={<Controls />} tabs={[
        { id: 'pages', label: t('Pages'), content: <ViewTable view="pages" /> },
        { id: 'requests', label: t('Requests'), content: <ViewTable view="requests" /> },
        { id: 'database', label: t('Database'), content: <ViewTable view="database" /> },
        { id: 'jobs', label: t('Jobs'), content: <ViewTable view="jobs" /> },
        { id: 'assistant-runs', label: t('Assistant runs'), content: <ViewTable view="assistant-runs" /> },
      ]} />
      <LoadState />
      {summary.value && <StatusLine summary={summary.value} />}
    </section>
  </ModelContext>;
}

function ColumnHeader({ column }: { column: Column }) {
  const t = useT();
  const model = use(ModelContext)!;
  return <th scope="col" aria-sort={model.sort === column.key ? 'descending' : 'none'}>
    <button type="button" data-value={column.key} onClick={model.chooseSort}>{column.label ? t(column.label) : column.name}</button></th>;
}
const columnByKey = new Map(columns.map(column => [column.key, column] as const));
const columnHeader = (column: Column) => <ColumnHeader key={column.key} column={column} />;
const groupRows = (row: TableRow) => <GroupRows key={groupKey(row)} {...row} />;
const valueCell = (cell: TableRow['cells'][number]) => <ValueCell key={cell.key} cell={cell} />;
const slowestEntry = (entry: ObservabilityGroup['slowest'][number]) => <SlowestEntry key={entry.traceId + entry.startedAt} entry={entry} />;
const waterfallStep = (row: WaterfallRow) => <Step key={row.span.spanId} row={row} />;

/** Shared by every view: the time range and Refresh, at the right end of the tab row. */
function Controls() {
  const t = useT();
  const model = use(ModelContext)!;
  return <div className="observability-controls">
    <Select label={t('Time range')} value={model.window} onValueChange={model.chooseWindow} options={[
      { value: '1h', label: t('Last hour') }, { value: '24h', label: t('Last 24 hours') }, { value: '7d', label: t('Last 7 days') }]} />
    <IconButton variant="ghost" className="om-icon-button" label={t('Refresh')} onPress={model.summary.retry} agentHandle="observability-refresh"><RemixIcon name="refresh-line" size={18} /></IconButton>
  </div>;
}

/** Waiting for the timings, or why they are not here. */
function LoadState() {
  const t = useT();
  const { summary } = use(ModelContext)!;
  return <>
    {summary.failed && <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t('Could not load the timings.')} retrying={summary.loading} onRetry={summary.retry} />}
    {summary.loading && !summary.failed && !summary.value && <Spinner label={t('Loading timings…')} />}
  </>;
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

function ViewTable({ view }: { view: View }) {
  const t = useT();
  const model = use(ModelContext)!;
  const summary = model.summary.value;
  if (!summary) return null;
  const groups = visibleGroups({ groups: summary.groups, view, sort: model.sort });
  if (groups.length > 0) return <GroupTable view={view} groups={groups} />;
  return <p className="observability-empty">
    {summary.recording && <span>{t('Nothing has been timed in this range yet.')}</span>}
    <Notes view={view} />
  </p>;
}

/** What to know when reading the numbers, behind small icons: hover, focus or tap. */
function Notes({ view }: { view: View }) {
  const t = useT();
  return <span className="observability-notes">
    <InfoTip label={t('P95: 95 of 100 loads were this fast or faster. P50, P90 and P99 work the same way.')}
      icon={<RemixIcon name="information-line" size={16} />} agentHandle={'observability-percentiles-' + view} />
    {view === 'database' && <InfoTip label={t('Only database queries that take 50 ms or longer are recorded.')}
      icon={<span className="observability-warning"><RemixIcon name="alert-fill" size={16} /></span>} agentHandle="observability-slow-queries" />}
  </span>;
}

function GroupTable({ view, groups }: { view: View; groups: readonly ObservabilityGroup[] }) {
  const { t, locale } = useI18n();
  return <div className="observability-scroll"><table className="observability-table">
    <thead><tr>
      {/* The header is named by its word alone, not by the notes beside it. */}
      <th scope="col" aria-label={t('Name')}>{t('Name')}<Notes view={view} /></th>
      {columns.map(columnHeader)}
    </tr></thead>
    <tbody>{tableRows({ groups, columns, locale }).map(groupRows)}</tbody>
  </table></div>;
}

/** Carries its column name for the narrow layout, where each value stands on its own. */
function ValueCell({ cell }: { cell: TableRow['cells'][number] }) {
  const t = useT();
  const column = columnByKey.get(cell.key)!;
  return <td data-label={column.label ? t(column.label) : column.name}>{cell.text}</td>;
}

function GroupRows({ group, cells }: TableRow) {
  const t = useT();
  const model = use(ModelContext)!;
  const key = groupKey({ group });
  const open = model.group === key;
  return <>
    <tr>
      <th scope="row"><button type="button" data-value={key} aria-expanded={open} onClick={model.chooseGroup}>
        <RemixIcon name={open ? 'arrow-down-s-line' : 'arrow-right-s-line'} size={16} />{spanTitle({ name: group.name, label: group.label, t })}
      </button>{group.name !== 'page.open' && <span className="observability-kind">{t(kindName(group))}</span>}</th>
      {cells.map(valueCell)}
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
    <button type="button" data-value={entry.traceId} aria-expanded={model.traceId === entry.traceId} onClick={model.chooseTrace}>
      <span>{times.format(entry.startedAt)}</span>
      <span className="observability-failed">{entry.failed && t('Failed')}</span>
      <span className="observability-slowest-duration">{duration({ ms: entry.durationMs, locale })}</span>
      <RemixIcon name={model.traceId === entry.traceId ? 'arrow-down-s-line' : 'arrow-right-s-line'} size={16} />
    </button></li>;
}

function Trace() {
  const t = useT();
  const { trace, copied, copyTraceId } = use(ModelContext)!;
  if (trace.failed) return <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t('Could not load this trace.')} retrying={trace.loading} onRetry={trace.retry} />;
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
