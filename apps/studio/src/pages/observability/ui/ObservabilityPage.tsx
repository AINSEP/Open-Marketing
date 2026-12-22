import { createContext, use } from 'react';
import type { CSSProperties } from 'react';
import { IconButton, Notice, Spinner } from '@jini-ai/ui-kit/react';
import { RemixIcon, useI18n, useT } from '@jini-ai/ui';
import type { ObservabilityGroup, ObservabilitySummary, TraceDetail } from '@open-marketing/contracts';
import { RetryButton } from '../../../shared/ui/RetryButton.js';
import { useObservability, type ObservabilityHost, type ObservabilityModel } from '../model/observability.hooks.js';
import { duration, groupKey, kindName, spanTitle, visibleGroups, waterfall, type SortKey, type WaterfallRow } from '../model/observability.rules.js';
import './observability.css';

const ModelContext = createContext<ObservabilityModel | null>(null);
const windows = [['1h', 'Last hour'], ['24h', 'Last 24 hours'], ['7d', 'Last 7 days']] as const;
const views = [['pages', 'Page loads'], ['actions', 'Actions and tasks']] as const;
/** Percentile names are the same in every language; only the other two columns are translated. */
const columns: readonly { readonly key: SortKey; readonly name: string; readonly label?: string }[] = [
  { key: 'p50Ms', name: 'P50' }, { key: 'p90Ms', name: 'P90' }, { key: 'p95Ms', name: 'P95' }, { key: 'p99Ms', name: 'P99' },
  { key: 'count', name: 'count', label: 'Count' }, { key: 'failures', name: 'failures', label: 'Failures' }];

/** How long pages and actions take on this computer, down to one request's waterfall. */
export function ObservabilityPage(props: ObservabilityHost) {
  const t = useT();
  const model = useObservability(props);
  const { summary } = model;
  return <ModelContext value={model}>
    <section className="settings-card observability-page" aria-label={t('Observability')} aria-busy={summary.loading}>
      <Toolbar />
      <p className="observability-help">{t('P95: 95 of 100 loads were this fast or faster. P50, P90 and P99 work the same way.')}</p>
      {summary.failed && <><p role="alert">{t('Could not load the timings.')}</p><RetryButton onRetry={summary.retry} /></>}
      {summary.loading && !summary.value && <Spinner label={t('Loading timings…')} />}
      {summary.value && <Summary summary={summary.value} />}
    </section>
  </ModelContext>;
}

function Toolbar() {
  const t = useT();
  const model = use(ModelContext)!;
  return <div className="observability-toolbar">
    <div className="observability-choices" role="group" aria-label={t('Show')}>{views.map(([value, label]) =>
      <button key={value} type="button" data-value={value} aria-pressed={model.view === value} onClick={model.chooseView}>{t(label)}</button>)}</div>
    <div className="observability-choices" role="group" aria-label={t('Time range')}>{windows.map(([value, label]) =>
      <button key={value} type="button" data-value={value} aria-pressed={model.window === value} onClick={model.chooseWindow}>{t(label)}</button>)}</div>
    <IconButton variant="ghost" className="om-icon-button" label={t('Refresh')} onPress={model.summary.retry} agentHandle="observability-refresh"><RemixIcon name="refresh-line" size={18} /></IconButton>
  </div>;
}

function Summary({ summary }: { summary: ObservabilitySummary }) {
  const t = useT();
  const model = use(ModelContext)!;
  const groups = visibleGroups({ groups: summary.groups, view: model.view, sort: model.sort });
  return <>
    {!summary.recording && <Notice tone="danger">{t('Timings are not being recorded right now.')}</Notice>}
    {summary.truncated && <p className="observability-help">{t('There is more data than can be shown. Choose a shorter time range.')}</p>}
    {groups.length === 0 ? <p>{t('Nothing has been timed in this range yet.')}</p> : <GroupTable groups={groups} />}
  </>;
}

function GroupTable({ groups }: { groups: readonly ObservabilityGroup[] }) {
  const t = useT();
  const model = use(ModelContext)!;
  return <div className="observability-scroll"><table className="observability-table">
    <thead><tr>
      <th scope="col">{t('Name')}</th>
      {columns.map(({ key, name, label }) => <th key={key} scope="col" aria-sort={model.sort === key ? 'descending' : 'none'}>
        <button type="button" data-value={key} onClick={model.chooseSort}>{label ? t(label) : name}</button></th>)}
    </tr></thead>
    <tbody>{groups.map(group => <GroupRows key={groupKey({ group })} group={group} />)}</tbody>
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
      </button>{model.view === 'actions' && <span className="observability-kind">{t(kindName(group))}</span>}</th>
      {columns.map(({ key: column }) => <td key={column}>{column === 'count' || column === 'failures'
        ? group[column].toLocaleString(locale) : duration({ ms: group[column], locale })}</td>)}
    </tr>
    {open && <tr><td colSpan={columns.length + 1}><Slowest group={group} /></td></tr>}
  </>;
}

function Slowest({ group }: { group: ObservabilityGroup }) {
  const { t, locale } = useI18n();
  const model = use(ModelContext)!;
  const times = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
  return <div className="observability-detail">
    <h4>{t('Slowest')}</h4>
    <ul className="observability-slowest">{group.slowest.map(entry => <li key={entry.traceId + entry.startedAt}>
      <button type="button" data-value={entry.traceId} aria-pressed={model.traceId === entry.traceId} onClick={model.chooseTrace}>
        <span>{times.format(entry.startedAt)}</span><strong>{duration({ ms: entry.durationMs, locale })}</strong>
        {entry.failed && <span className="observability-failed">{t('Failed')}</span>}
      </button></li>)}</ul>
    {model.traceId && <Trace />}
  </div>;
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
    <ol className="observability-waterfall">{waterfall(detail).map(row => <Step key={row.span.spanId} row={row} />)}</ol>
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
