import { createContext, use } from 'react';
import { IconButton } from '@jini-ai/ui-kit/react';
import { RemixIcon, useI18n, useT } from '@jini-ai/ui';
import type { ChartProviderRegistry } from '@jini-ai/ui/charts';
import { agentHandle, agentHandleSegment } from '@jini-ai/core/agent-handles';
import { SavedReportChart, defaultSiteChartProvider, useStudioChartProviders } from '../../../features/chart-providers/index.js';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { useEmptyChartRegistry, useReports } from '../model/reports.hooks.js';
import type { ReportsProps } from '../model/reports.hooks.js';
import './reports.css';

type Charts = { providers: ChartProviderRegistry; loading: boolean; siteProvider: string };
type Card = ReturnType<typeof useReports>['cards'][number];
const ChartsContext = createContext<Charts | null>(null);

/** Charts pinned from chat, drawn with the chat chart path, refreshable from ad data, exportable as CSV. */
export function ReportsPage(props: ReportsProps) {
  return props.charts ? <WithProviders {...props} charts={props.charts} /> : <TableOnly {...props} />;
}
function TableOnly(props: ReportsProps) {
  const providers = useEmptyChartRegistry();
  return <Reports {...props} charts={{ providers, loading: false, siteProvider: props.siteProvider ?? defaultSiteChartProvider }} />;
}
function WithProviders(props: ReportsProps & { charts: NonNullable<ReportsProps['charts']> }) {
  const snapshot = useStudioChartProviders(props.charts);
  return <Reports {...props} charts={{ providers: snapshot.providers, loading: snapshot.loading, siteProvider: props.siteProvider ?? defaultSiteChartProvider }} />;
}

function Reports(props: Omit<ReportsProps, 'charts'> & { charts: Charts }) {
  const t = useT();
  const reports = useReports({ api: props.api, runtime: props.runtime });
  return <section className="settings-card reports-page" data-shell-surface="card" aria-label={t('Saved reports')}>
    {reports.busy && <p role="status">{t('Loading reports…')}</p>}
    {reports.error && (reports.retry ? <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t(reports.error)} onRetry={reports.retry} /> : <p role="alert">{t(reports.error)}</p>)}
    {!reports.busy && !reports.error && reports.cards.length === 0 && <p>{t('No saved reports yet. Ask the assistant to pin a chart from chat.')}</p>}
    <ChartsContext value={props.charts}><ul className="report-list" aria-label={t('Saved reports')}>{reports.cards.map(renderCard)}</ul></ChartsContext>
  </section>;
}

/** React map ABI; every handler comes from the model. */
const renderCard = ((card: Card) => <ReportCard key={card.report.reportId} card={card} />) satisfies Parameters<Card[]['map']>[0];

function ReportCard({ card }: { card: Card }) {
  const { t, locale } = useI18n();
  const charts = use(ChartsContext)!;
  const { busy } = card;
  const { report } = card;
  const handle = 'report-' + agentHandleSegment({ value: report.reportId });
  const updated = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(report.refreshedAt ?? report.updatedAt);
  return <li className="report-card" data-agent-selection="row" data-agent-selection-id={report.reportId} {...agentHandle({ handle }, { label: report.name, role: 'region' })}>
    <header className="report-header">
      <div><h3>{report.name}</h3><p className="measure-help">{t('Updated {date}', { date: updated })}</p></div>
      <div className="report-actions">
        {report.source && <IconButton variant="ghost" className="om-icon-button" label={t('Refresh')} disabled={busy} onPress={card.onRefresh} agentHandle={handle + '-refresh'}><RemixIcon name="refresh-line" size={18} /></IconButton>}
        <IconButton variant="ghost" className="om-icon-button" label={t('Export CSV')} disabled={busy} onPress={card.onExport} agentHandle={handle + '-csv'}><RemixIcon name="download-line" size={18} /></IconButton>
        <IconButton variant="ghost" className="om-icon-button" label={t('Delete report')} disabled={busy} onPress={card.onDelete} agentHandle={handle + '-delete'}><RemixIcon name="delete-bin-line" size={18} /></IconButton>
      </div>
    </header>
    {card.spec ? <SavedReportChart spec={card.spec} {...charts} /> : <p role="alert">{t('Reports unavailable.')}</p>}
  </li>;
}
