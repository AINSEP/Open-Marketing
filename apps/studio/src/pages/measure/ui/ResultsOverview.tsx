import { useI18n, useT } from '@jini-ai/ui';
import type { ResultsProvider } from '@open-marketing/contracts';
import { scaledMetricText } from '../../../widgets/workspace-canvas/index.js';
import { formatWindow, useResultsOverview } from '../model/results-overview.hooks.js';
import type { MeasureProps } from '../model/measure.hooks.js';

export function ResultsOverview(props: Pick<MeasureProps, 'api' | 'runtime'>) {
  const t = useT();
  const { state, period, submit } = useResultsOverview(props);
  return <section className="measure-panel" aria-label={t('Results overview')} aria-busy={state.kind === 'loading'}>
    <form onSubmit={submit} className="measure-fields">
      <fieldset className="measure-form-grid" disabled={state.kind === 'loading'}>
        <legend>{t('Results dates in UTC')}</legend>
        <label>{t('Start date')}<input name="start" type="date" defaultValue={period.start} required /></label>
        <label>{t('End date (exclusive)')}<input name="end" type="date" defaultValue={period.end} required /></label>
        <div className="measure-actions"><button className="primary-button" type="submit">{t(state.kind === 'failed' ? 'Try again' : 'Load')}</button></div>
      </fieldset>
    </form>
    {state.kind === 'loading' && <p role="status">{t('Loading…')}</p>}
    {state.kind === 'failed' && <p role="alert">{t('Results unavailable. Check the connection and try again.')}</p>}
    {state.kind === 'invalid' && <p role="alert">{t('Choose a period of 1–366 days.')}</p>}
    {state.kind === 'loaded' && <OverviewDetails overview={state.overview} />}
  </section>;
}

type Loaded = Extract<ReturnType<typeof useResultsOverview>['state'], { kind: 'loaded' }>['overview'];
function OverviewDetails({ overview }: { overview: Loaded }) {
  const t = useT();
  return <div className="measure-subsection measure-stack">
    <p>{t('{period}; timezone: {timezone}', { period: formatWindow({ window: overview.window }), timezone: 'UTC' })}</p>
    <h3>{t('Website visitors')}</h3>
    {overview.rows.length > 0 ? <ul>{overview.rows.map(renderChannel)}</ul>
      : <p>{t('No website visits in this period.')} <a href="#measure?tab=tracking-setup">{t('Tracking setup')}</a></p>}
    <p>{t('New leads')}: {overview.newLeads ?? t('Unavailable')}</p>
    {overview.notices.map(renderNotice)}
    {overview.providers?.map(renderProvider)}
    {overview.providersLimited && <p role="status">{t('Some connected reports could not be shown.')}</p>}
  </div>;
}

const renderNotice = ((notice: string) => <p key={notice}>{notice}</p>) satisfies Parameters<string[]['map']>[0];
function renderChannel(row: Loaded['rows'][number]) { return <li key={row.channel}>{row.channel}: {row.visitors}</li>; }
function renderProvider(provider: ResultsProvider) {
  return <ProviderSection key={JSON.stringify([provider.kind, provider.name, provider.connectionId, provider.accountId])} provider={provider} />;
}

function ProviderSection({ provider }: { provider: ResultsProvider }) {
  const t = useT();
  return <section className="measure-subsection">
    <h3>{provider.name}</h3>
    <p>{provider.accountId}</p>
    <ProviderReport provider={provider} />
    {provider.summary && (!provider.summary.complete || provider.summary.truncated) && <p>{t('This report has partial coverage.')}</p>}
  </section>;
}

function ProviderReport({ provider }: { provider: ResultsProvider }) {
  const t = useT();
  if (provider.summary === null) return <p>{t('Unavailable')}</p>;
  if (provider.kind === 'sales.summary.v1') return <ul>{provider.summary.totals.map(renderSales)}</ul>;
  return <><p>{t('Website visitors')}: {provider.summary.totals.visitors}</p><ul>{provider.summary.rows.map(renderTraffic)}</ul></>;
}

function renderSales(row: NonNullable<Extract<ResultsProvider, { kind: 'sales.summary.v1' }>['summary']>['totals'][number]) {
  return <SalesTotal key={row.currency} row={row} />;
}

function SalesTotal({ row }: { row: Parameters<typeof renderSales>[0] }) {
  const { t, locale } = useI18n();
  const negative = row.netMicros.startsWith('-');
  const net = scaledMetricText({ t, locale, value: negative ? row.netMicros.slice(1) : row.netMicros });
  return <li>{t('Net sales')}: {negative ? '−' + net : net} {row.currency} · {t('Orders')}: {row.orders}</li>;
}

function renderTraffic(row: NonNullable<Extract<ResultsProvider, { kind: 'traffic.summary.v1' }>['summary']>['rows'][number]) {
  return <li key={JSON.stringify([row.channel, row.detail])}>{row.channel}{row.detail && ' · ' + row.detail}: {row.visitors}</li>;
}
