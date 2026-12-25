import { useT } from '@jini-ai/ui';
import { Select } from '@jini-ai/ui/admin-widgets';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { selectChange } from '../../../shared/ui/select-change.js';
import { InlineCopy } from '../../../widgets/workspace-canvas/index.js';
import { useMeasure } from '../model/measure.hooks.js';
import type { MeasureDisplay, MeasureProps } from '../model/measure.hooks.js';
import { ApprovalCard } from '../../../features/approve/index.js';

/** Persisted vendor observations beside frozen OM creation cohorts, without mixed totals. */
export function MeasurePage(props: MeasureProps) {
  const t = useT();
  const measure = useMeasure(props);
  return <section className="measure-panel" aria-label={t("Campaign results")} aria-busy={measure.busy}>
    <p>{t("Compare platform-reported results with leads verified by Open Marketing.")}</p>
    {measure.emptyConnections && <p className="measure-notice"><InlineCopy template={t("No connections available. {link} to connect an account, then return here.")} values={{ "{link}": <AgentPluginsLink /> }} /></p>}
    <fieldset className="measure-fields measure-filters" disabled={measure.busy}>
      <legend className="sr-only">{t("Results filters")}</legend>
      <div className="measure-form-grid">
        <label>{t("Connection")}<Select aria-label={t("Connection")} agentHandle="measure-on-connection" value={measure.form.connectionId} onChange={selectChange({ change: measure.onConnection })} options={measure.connectionOptions} disabled={measure.busy} translate={t} /></label>
        <div><label>{t("Account ID")}<input data-agent-element="measure-on-account" value={measure.form.accountId} onChange={measure.onAccount} maxLength={256}
          aria-describedby={measure.accountName ? "measure-account-name" : undefined} /></label>
          {measure.accountName && <p className="measure-help" id="measure-account-name">{measure.accountName}</p>}</div>
        <label>{t("Start date")}<input data-agent-element="measure-on-start" type="date" value={measure.form.start} onChange={measure.onStart} aria-describedby="measure-range-help" /></label>
        <label>{t("End date (exclusive)")}<input data-agent-element="measure-on-end" type="date" value={measure.form.end} onChange={measure.onEnd} aria-describedby="measure-range-help" /></label>
      </div>
      <p id="measure-range-help" className="measure-help">{t("Choose 1–31 days; the end date is not included. Load shows saved results. Refresh requests a new report.")}</p>
      <div className="measure-actions"><button data-agent-element="measure-load" className="primary-button" type="button" onClick={measure.load}>{t("Load")}</button><button data-agent-element="measure-refresh" type="button" onClick={measure.refresh} disabled={measure.awaitingOperation}>{t("Refresh")}</button>{measure.checkingAvailable && <button data-agent-element="measure-check-status" type="button" onClick={measure.checkStatus}>{t("Check status")}</button>}</div>
    </fieldset>
    {measure.card && <ApprovalCard key={measure.card.cardId} card={measure.card} api={props.api} runtime={props.runtime} sample={false} />}
    {measure.reconnect && <p className="measure-notice measure-warning"><InlineCopy template={t("Reconnect required. {link}")} values={{ "{link}": <AgentPluginsLink /> }} /></p>}
    {measure.disconnected && <p className="measure-notice measure-warning"><InlineCopy template={t("Connection disconnected. {link}")} values={{ "{link}": <AgentPluginsLink /> }} /></p>}
    {measure.busy && <p className="measure-notice" role="status">{t("Loading…")}</p>}
    {measure.status && <p className="measure-notice" role="status">{measure.status}</p>}
    {measure.error && (measure.retryLoad ? <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={measure.error} retrying={measure.busy} onRetry={measure.retryLoad} /> : <p role="alert" className="error-notice">{measure.error}</p>)}
    {measure.display && <Results display={measure.display} />}
  </section>;
}
function AgentPluginsLink() {
  const t = useT();
  return <a href="#/addons/agent-plugins">{t("Open Agent Plugins")}</a>;
}
// JINI gap: NativeDataTable cannot render verified-lead links, the localized empty state, or the table caption and campaign row headers.
function Results(props: { display: MeasureDisplay }) {
  const t = useT();
  return <div className="measure-subsection measure-stack">
    <h3>{t("Saved results")}</h3>
    <p className="measure-help">{t('{period}; timezone: {timezone}', { period: props.display.period, timezone: props.display.timezone })}</p>
    <p className="measure-coverage">{t('Coverage: {coverage}. Missing days: {days}.', { coverage: props.display.coverage, days: props.display.missingDays })}</p>
    <div className="measure-table-scroll" role="region" aria-label={t("Campaign results table; scroll horizontally for more columns")} tabIndex={0}>
      <table className="measure-table"><caption className="sr-only">{t("Persisted campaign results")}</caption><thead><tr>
        <th scope="col">{t("Campaign")}</th><th scope="col">{t("Spend")}</th><th scope="col">{t("Impressions")}</th><th scope="col">{t("Clicks")}</th>
        <th scope="col">{t("Conversions")} <span>{t("(reported by platform)")}</span></th><th scope="col">{t("Leads")} <span>{t("(OM-verified)")}</span></th>
      </tr></thead><tbody>{props.display.rows.map(renderRow)}
        {props.display.rows.length === 0 && <tr><td className="measure-empty" colSpan={6}>{t("No campaign observations or attributed leads for this period.")}</td></tr>}
      </tbody></table>
    </div>
    <p className="measure-table-hint measure-help">{t("Scroll horizontally to see all columns.")}</p>
    <p>{t('Workspace unattributed enquiries: {count}. Counted in this account’s timezone; never sum across account views.', { count: props.display.unattributed })}</p>
    <div className="measure-evidence">
      <h3>{t("How attribution is counted")}</h3>
      <p>{t("Last paid touch within 30 days (last_paid_touch_30d.v1), frozen when the lead is captured. Visitors are tracked only after consent; enquiries without a consented paid touch appear as unattributed.")}</p>
    </div>
    <details className="measure-disclosure" open><summary>{t("Report freshness and history")}</summary>
      <ul className="measure-observations" aria-label={t("Reporting observations")}>{props.display.observations.map(renderObservation)}</ul>
    </details>
  </div>;
}
/** React map ABIs; metric formatting and evidence projection live in the model. */
function renderRow(row: MeasureDisplay['rows'][number]) {
  return <ResultRow key={row.id} row={row} />;
}
function ResultRow({ row }: { row: MeasureDisplay['rows'][number] }) {
  const t = useT();
  return <tr><th scope="row">{row.id}</th><td>{row.spend}</td><td>{row.impressions}</td><td>{row.clicks}</td><td>{row.conversions}</td>
    <td>{row.leads}{row.leadHref && <><br /><a href={row.leadHref}>{t('View verified leads')}</a></>}</td></tr>;
}
const renderObservation = ((observation: string) => <li key={observation}>{observation}</li>) satisfies Parameters<string[]['map']>[0];
