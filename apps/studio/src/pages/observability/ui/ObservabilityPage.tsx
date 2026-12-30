import { ObservabilityPage as DiagnosticsModule } from '@jini-ai/observability/react';
import '@jini-ai/observability/react/styles.css';
import { createContext, use } from 'react';
import type { CSSProperties, MouseEvent, ReactNode } from 'react';
import { Button, IconButton, Notice, Select, Spinner } from '@jini-ai/ui-kit/react';
import { RemixIcon, useI18n, useT } from '@jini-ai/ui';
import { InfoTip } from '@jini-ai/ui/admin-widgets';
import type { ObservabilityAddedTab, ObservabilityScope } from '@jini-ai/core/contracts/observability-module';
import type { ObservabilityGroup, ObservabilitySummary, TraceDetail } from '@open-marketing/contracts';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { PageTabs } from '../../../shared/ui/PageTabs.js';
import { ListFilter } from '../../../shared/ui/ListFilter.js';
import { useListFilter } from '../../../shared/ui/list-filter.hooks.js';
import { useDiagnosticHost, useNamedDiagnosticPages, useObservability, usePageAddress, useShownRows, type ObservabilityHost, type ObservabilityModel } from '../model/observability.hooks.js';
import { detailsAddress, duration, groupKey, keyedExamples, kindNote, megabytes, namedRows, rowsAtOnce, spanTitle, visibleGroups, waterfall,
  type NamedRow, type SortKey, type TableRow, type View, type WaterfallRow } from '../model/observability.rules.js';
import './observability.css';

const ModelContext = createContext<ObservabilityModel | null>(null);
type Column = { readonly key: SortKey; readonly name: string; readonly label?: string };
/** Percentile names are the same in every language; only the other two columns are translated. */
const columns: readonly Column[] = [
  { key: 'p50Ms', name: 'P50' }, { key: 'p95Ms', name: 'P95' },
  { key: 'count', name: 'count', label: 'Count' }, { key: 'failures', name: 'failures', label: 'Failed' }];

/** How long pages and actions take on this computer, down to one request's waterfall. */
const DiagnosticHost = createContext<ObservabilityHost | null>(null);

type Header = { readonly scope?: ObservabilityScope | undefined };

function HostRecordingStatus({ scope }: Header) {
  return <RecordingStatus {...use(DiagnosticHost)!} scope={scope} />;
}

function HostTimingDetails({ scope }: Header) {
  return <TimingDetails {...use(DiagnosticHost)!} scope={scope} />;
}

/** The shared tab says whether events are recorded; this says where they are kept and where they go. */
function UsageNote() {
  const t = useT();
  return <p className="observability-help">
    {t('Usage events are saved on this computer for up to 60 days. If you connect an analytics service, they are also sent there.')}
    {' '}<a href="#settings?tab=usage-sharing">{t('Usage data settings')}</a>
  </p>;
}

const addedPanels = [{ tab: 'overview', id: 'recording-status', Panel: HostRecordingStatus },
  { tab: 'product-usage', id: 'usage-note', Panel: UsageNote }];

/** A pointer click leaves no focus on a tab, so a later key press (Shift for a screenshot) cannot box it.
 * Keyboard activation reports detail 0 and keeps its ring. TEMPORARY until the shared Jini tab row does this. */
function releasePointerFocus(event: MouseEvent<HTMLElement>) {
  if (event.detail > 0) (event.target as Element).closest<HTMLElement>('[role="tab"]')?.blur();
}

export function ObservabilityPage(props: ObservabilityHost) {
  const { locale, t } = useI18n();
  const data = useNamedDiagnosticPages({ data: props.api.diagnostics, t });
  const host = useDiagnosticHost(props);
  const page = usePageAddress();
  const addedTabs: readonly ObservabilityAddedTab<ReactNode>[] = [
    { id: detailsAddress, label: t('Details'), panels: [{ id: detailsAddress, Panel: HostTimingDetails }] },
  ];
  if (!data) return <TimingDetails {...host} />;
  return <DiagnosticHost value={host}>
    <section className="observability-module" aria-label={t('Observability')} onClickCapture={releasePointerFocus}>
      <DiagnosticsModule data={data} locale={locale} slots={{ translate: t }} addedPanels={addedPanels} addedTabs={addedTabs}
        activeTab={page.address} onTabChange={page.openAddress} />
    </section>
  </DiagnosticHost>;
}

function RecordingStatus(props: ObservabilityHost & Header) {
  const model = useObservability(props, { header: props.scope });
  const { summary } = model;
  return <ModelContext value={model}>
    <LoadState />
    {summary.value && <><Alerts summary={summary.value} /><StatusLine summary={summary.value} /></>}
  </ModelContext>;
}

function TimingDetails(props: ObservabilityHost & Header) {
  const t = useT();
  const model = useObservability(props, { header: props.scope });
  const { summary } = model;
  return <ModelContext value={model}>
    <section className="observability-page" aria-label={t('Observability')} aria-busy={summary.loading}>
      {summary.value && <Alerts summary={summary.value} />}
      {/* Inside the shared page its header already holds the time range and Refresh. */}
      <PageTabs page="observability" toolbar={props.scope ? undefined : <Controls />} tabs={[
        { id: 'pages', label: t('Page-open attempts'), content: <ViewTable view="pages" /> },
        { id: 'requests', label: t('Requests'), content: <ViewTable view="requests" /> },
        { id: 'database', label: t('Database'), content: <ViewTable view="database" /> },
        { id: 'jobs', label: t('Jobs'), content: <ViewTable view="jobs" /> },
        { id: 'startup', label: t('Startup'), content: <ViewTable view="startup" /> },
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
const groupRows = (row: NamedRow) => <GroupRows key={groupKey(row)} {...row} />;
const rowFields = ({ item }: { item: NamedRow }) => ({ status: '', text: [item.title, ...item.notes, item.group.label] });
const valueCell = (cell: TableRow['cells'][number]) => <ValueCell key={cell.key} cell={cell} />;
type Example = { readonly id: string; readonly entry: ObservabilityGroup['slowest'][number] };
const slowestEntry = ({ id, entry }: Example) => <SlowestEntry key={id} id={id} entry={entry} />;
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
    {recording && !status.saveFailed && <span>{t('Timing recording on')}</span>}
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
  return <>
    {view === 'database' && <p className="observability-help">{t('Only database queries that take 50 ms or longer are recorded.')}</p>}
    {groups.length > 0 ? <GroupTable view={view} groups={groups} /> : <p className="observability-empty">
      {summary.recording && <span>{t('Nothing has been timed in this range yet.')}</span>}
      <Notes view={view} />
    </p>}
  </>;
}

/** What to know when reading the numbers, behind small icons: hover, focus or tap. */
function Notes({ view }: { view: View }) {
  const t = useT();
  return <span className="observability-notes">
    <InfoTip label={t('P95: 95 of 100 loads were this fast or faster. P50 is the middle one.')}
      icon={<RemixIcon name="information-line" size={16} />} agentHandle={'observability-percentiles-' + view} />
  </span>;
}

function GroupTable({ view, groups }: { view: View; groups: readonly ObservabilityGroup[] }) {
  const { t, locale } = useI18n();
  const { visible, filter } = useListFilter({ items: namedRows({ groups, columns, locale, t }), fieldsOf: rowFields, element: 'observability-search-' + view });
  const { shown, showMore } = useShownRows();
  const nameHeading = t(view === 'pages' ? 'Pages' : 'Name');
  return <>
    {groups.length > rowsAtOnce && <ListFilter filter={filter} />}
    <div className="observability-scroll"><table className="observability-table">
      <thead><tr>
        {/* The header is named by its word alone, not by the notes beside it. */}
        <th scope="col" aria-label={nameHeading}>{nameHeading}<Notes view={view} /></th>
        {columns.map(columnHeader)}
      </tr></thead>
      <tbody>{visible.slice(0, shown).map(groupRows)}</tbody>
    </table></div>
    {visible.length > shown && <Button variant="secondary" onPress={showMore}>{t('Show more')}</Button>}
  </>;
}

/** Carries its column name for the narrow layout, where each value stands on its own. */
function ValueCell({ cell }: { cell: TableRow['cells'][number] }) {
  const t = useT();
  const column = columnByKey.get(cell.key)!;
  return <td data-label={column.label ? t(column.label) : column.name}>{cell.text}</td>;
}

function GroupRows({ group, cells, title, notes }: NamedRow) {
  const model = use(ModelContext)!;
  const key = groupKey({ group });
  const open = model.group === key;
  return <>
    <tr>
      <th scope="row"><button type="button" data-value={key} aria-expanded={open} onClick={model.chooseGroup}>
        <RemixIcon name={open ? 'arrow-down-s-line' : 'arrow-right-s-line'} size={16} />{title}
      </button>{notes.length > 0 && <span className="observability-kind">{notes.join(' · ')}</span>}</th>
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
    <ul className="observability-slowest">{keyedExamples({ entries: group.slowest }).map(slowestEntry)}</ul>
    {model.traceId && <Trace />}
  </div>;
}

function SlowestEntry({ id, entry }: Example) {
  const { t, locale } = useI18n();
  const model = use(ModelContext)!;
  const times = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
  return <li>
    <button type="button" data-value={id} aria-expanded={model.example === id} onClick={model.chooseExample}>
      <span>{times.format(entry.startedAt)}</span>
      <span className="observability-failed">{entry.failed && t('Failed')}</span>
      <span className="observability-slowest-duration">{duration({ ms: entry.durationMs, locale })}</span>
      <RemixIcon name={model.example === id ? 'arrow-down-s-line' : 'arrow-right-s-line'} size={16} />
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
  const { steps, showMoreSteps } = use(ModelContext)!;
  const rows = waterfall(detail);
  return <>
    {detail.truncated && <p className="observability-help">{t('Only the first steps are shown.')}</p>}
    <ol className="observability-waterfall">{rows.slice(0, steps).map(waterfallStep)}</ol>
    {rows.length > steps && <Button variant="secondary" onPress={showMoreSteps}>{t('Show more')}</Button>}
  </>;
}

function Step({ row }: { row: WaterfallRow }) {
  const { t, locale } = useI18n();
  const { span } = row;
  const bar = { '--observability-left': row.left + '%', '--observability-width': row.width + '%', '--observability-depth': row.depth } as CSSProperties;
  return <li style={bar} data-failed={span.failed}>
    <span className="observability-step-name">{spanTitle({ name: span.name, label: span.label, t })}
      <span className="observability-kind">{kindNote({ name: span.name, label: span.label, t })}</span></span>
    <span className="observability-track" aria-hidden="true"><span /></span>
    <span className="observability-step-time">{span.durationMs === null ? t('Unfinished') : duration({ ms: span.durationMs, locale })}
      {span.failed && <span className="observability-failed">{t('Failed')}</span>}</span>
  </li>;
}
