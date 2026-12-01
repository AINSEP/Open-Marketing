import { useMeasure } from '../model/measure.hooks.js';
import type { IntegrationSummary } from '@open-marketing/contracts';
import type { MeasureDisplay, MeasureProps } from '../model/measure.hooks.js';
import { ApprovalCard } from '../../../features/approve/index.js';

/** Persisted vendor observations beside frozen OM creation cohorts, without mixed totals. */
export function MeasurePage(props: MeasureProps) {
  const measure = useMeasure(props);
  return <section className="measure-panel" aria-label="Campaign results" aria-busy={measure.busy}>
    <p>Compare platform-reported results with leads verified by Open Marketing.</p>
    {measure.emptyConnections && <p className="measure-notice">No connections available. <a href="#/addons/agent-plugins">Open Agent Plugins</a> to connect an account, then return here.</p>}
    <fieldset className="measure-fields measure-filters" disabled={measure.busy}>
      <legend className="sr-only">Results filters</legend>
      <div className="measure-form-grid">
        <label>Connection<select data-agent-element="measure-on-connection" value={measure.form.connectionId} onChange={measure.onConnection}>
          <option value="">Choose a connection</option>{measure.connections.map(renderConnection)}
        </select></label>
        <label>Account ID<input data-agent-element="measure-on-account" value={measure.form.accountId} onChange={measure.onAccount} maxLength={256} /></label>
        <label>Start date<input data-agent-element="measure-on-start" type="date" value={measure.form.start} onChange={measure.onStart} aria-describedby="measure-range-help" /></label>
        <label>End date (exclusive)<input data-agent-element="measure-on-end" type="date" value={measure.form.end} onChange={measure.onEnd} aria-describedby="measure-range-help" /></label>
      </div>
      <p id="measure-range-help" className="measure-help">Choose 1–31 days; the end date is not included. Load shows saved results. Refresh requests a new report.</p>
      <div className="measure-actions"><button data-agent-element="measure-load" className="primary-button" type="button" onClick={measure.load}>Load</button><button data-agent-element="measure-refresh" type="button" onClick={measure.refresh} disabled={measure.awaitingOperation}>Refresh</button>{measure.checkingAvailable && <button data-agent-element="measure-check-status" type="button" onClick={measure.checkStatus}>Check status</button>}</div>
    </fieldset>
    {measure.card && <ApprovalCard key={measure.card.cardId} card={measure.card} api={props.api} runtime={props.runtime} sample={false} />}
    {measure.reconnect && <p className="measure-notice measure-warning">Reconnect required. <a href="#/addons/agent-plugins">Open Agent Plugins</a></p>}
    {measure.disconnected && <p className="measure-notice measure-warning">Connection disconnected. <a href="#/addons/agent-plugins">Open Agent Plugins</a></p>}
    {measure.busy && <p className="measure-notice" role="status">Loading…</p>}
    {measure.status && <p className="measure-notice" role="status">{measure.status}</p>}
    {measure.error && <p className="error-notice" role="alert">{measure.error}</p>}
    {measure.display && <Results display={measure.display} />}
  </section>;
}
/** React map ABI, connection identity is obtained only from the existing integrations API. */
function renderConnection(connection: IntegrationSummary) {
  return <option key={connection.connectionId} value={connection.connectionId}>{connection.pluginId} / {connection.connectionId}</option>;
}
function Results(props: { display: MeasureDisplay }) {
  return <div className="measure-subsection measure-stack">
    <h3>Saved results</h3>
    <p className="measure-help">{props.display.period}; timezone: {props.display.timezone}</p>
    <p className="measure-coverage">Coverage: {props.display.coverage}. Missing days: {props.display.missingDays}.</p>
    <div className="measure-table-scroll" role="region" aria-label="Campaign results table; scroll horizontally for more columns" tabIndex={0}>
      <table className="measure-table"><caption className="sr-only">Persisted campaign results</caption><thead><tr>
        <th scope="col">Campaign</th><th scope="col">Spend</th><th scope="col">Impressions</th><th scope="col">Clicks</th>
        <th scope="col">Conversions <span>(reported by platform)</span></th><th scope="col">Leads <span>(OM-verified)</span></th>
      </tr></thead><tbody>{props.display.rows.map(renderRow)}
        {props.display.rows.length === 0 && <tr><td className="measure-empty" colSpan={6}>No campaign observations or attributed leads for this period.</td></tr>}
      </tbody></table>
    </div>
    <p className="measure-table-hint measure-help">Scroll horizontally to see all columns.</p>
    <p>Workspace unattributed enquiries: {props.display.unattributed}. Counted in this account’s timezone; never sum across account views.</p>
    <div className="measure-evidence">
      <h3>How attribution is counted</h3>
      <p>Last paid touch within 30 days (last_paid_touch_30d.v1), frozen when the lead is captured. Visitors are tracked only after consent; enquiries without a consented paid touch appear as unattributed.</p>
    </div>
    <details className="measure-disclosure" open><summary>Report freshness and history</summary>
      <ul className="measure-observations" aria-label="Reporting observations">{props.display.observations.map(renderObservation)}</ul>
    </details>
  </div>;
}
/** React map ABIs; metric formatting and evidence projection live in the model. */
function renderRow(row: MeasureDisplay['rows'][number]) {
  return <tr key={row.id}><th scope="row">{row.id}</th><td>{row.spend}</td><td>{row.impressions}</td><td>{row.clicks}</td><td>{row.conversions}</td><td>{row.leads}</td></tr>;
}
const renderObservation = ((observation: string) => <li key={observation}>{observation}</li>) satisfies Parameters<string[]['map']>[0];
