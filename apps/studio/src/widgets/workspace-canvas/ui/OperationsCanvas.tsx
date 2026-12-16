import { useT } from '@jini-ai/ui';
import type { ReactElement } from "react";
import { filterList, listStatuses, ListFilter, PluginLogo, statusOptions, useListFilter } from "../../../shared/ui/index.js";
import type { FilterableItem } from "../../../shared/ui/index.js";
import type { OperationsModel, ReportView } from "./WorkspaceCanvas.hooks.js";

const grantStatuses = { active: 'active', revoked: 'revoked', unavailable: 'unavailable' };
const connectionStatuses = { connected: 'connected', reauthentication_required: 'reauthentication required', not_connected: 'not connected' };
const pluginStatuses = { admitted: 'admitted', update_requires_review: 'update requires review', revoked: 'revoked' };
const activityStatuses = { recorded: 'recorded', pending: 'pending', unknown: 'unknown' };

/** Source-labelled evidence and sanitized capability status; recovery actions await j22. */
export function OperationsCanvas(props: { readonly model: OperationsModel; readonly target: "measure" | "connections" | "plugins" | "activity" }): ReactElement {
  const t = useT();
  const filter = useListFilter();
  const activity = filterList({ items: props.model.activity, query: filter.query, status: filter.status, fieldsOf: activityFields });
  return <>
    {props.target === "measure" && <>
      <div className="section-heading"><h2>{t("Three views of evidence")}</h2></div>
      <p className="muted domain-note">{t("OM ledger costs, platform reports and OM attribution have separate truth models. CAC availability and reasons come from the API; platform totals are not summed here.")}</p>
      <div className="canvas-grid">{props.model.reports.map(renderReport)}</div>
      {props.model.reports.length === 0 && <p>{t("Your measurement reports will appear here. Connect an account in Integrations to begin.")}</p>}
      <section className="settings-card domain-section" aria-label={t("Measurement grant")}><h2>{t("Measurement grant")}</h2><p>{t('Status: {status}', { status: t(grantStatuses[props.model.measurementGrant.status]) })}</p>
        <dl><div><dt>{t("Events")}</dt><dd>{renderScopes({ scopes: props.model.measurementGrant.events })}</dd></div><div><dt>{t("Destinations")}</dt><dd>{renderScopes({ scopes: props.model.measurementGrant.destinations })}</dd></div><div><dt>{t("Purpose")}</dt><dd>{renderScopes({ scopes: props.model.measurementGrant.purposes })}</dd></div></dl><p>{props.model.measurementGrant.detail}</p><p className="muted">{t("Grant editing awaits server integration.")}</p>
      </section>
    </>}
    {props.target === "connections" && <>
      <p className="muted domain-note">{t("Credentials stay on the server. Browser connection and reauthentication flows await server integration.")}</p>
      <div className="canvas-grid">{props.model.connections.map(renderConnection)}</div>
      {props.model.connections.length === 0 && <p>{t("Your connected accounts will appear here. Open Integrations to connect one.")}</p>}
    </>}
    {props.target === "plugins" && <>
      <p className="muted domain-note">{t("Installation grants no spend authority. Install, update and revoke controls await server integration.")}</p>
      <div className="canvas-grid">{props.model.plugins.map(renderPlugin)}</div>
      {props.model.plugins.length === 0 && <p>{t("Your available plugins will appear here. Open Agent Plugins to manage them.")}</p>}
    </>}
    {props.target === "activity" && <>
      <p className="muted domain-note">{t("Follow operation, job and audit evidence together. Recorded approvals do not confirm execution.")}</p>
      <ListFilter controls={filter} options={statusOptions({ statuses: listStatuses({ items: props.model.activity }), t })}
        element="activity-search" empty={activity.length === 0 && props.model.activity.length > 0} />
      <div className="canvas-grid">{activity.map(renderActivity)}</div>
      {props.model.activity.length === 0 && <p>{t("Your jobs and outcomes will appear here. Ask the assistant to get started.")}</p>}
    </>}
  </>;
}
function ReportCard(props: { readonly item: ReportView }): ReactElement {
  const t = useT();
  return <article className="canvas-card" aria-label={props.item.title} tabIndex={0} data-agent-selection="row" data-agent-selection-id={props.item.id}><div className="canvas-card-body"><span className="row-status">{props.item.sourceText}</span><h3>{props.item.title}</h3><p>{props.item.period}</p>
    <dl className="domain-facts"><div><dt>{t("CAC")}</dt><dd>{props.item.cacText}</dd></div></dl>{props.item.cacReason && <p>{props.item.cacReason}</p>}
    <details open><summary>{t("Freshness, gaps and restatement")}</summary><p>{props.item.freshness}</p><ul className="domain-evidence">{renderGaps({ gaps: props.item.gaps })}</ul><p>{props.item.restatementText}</p><code>{props.item.id}</code>{props.item.restates && <a href="#activity">{t("Inspect restatement activity")}</a>}</details>
  </div></article>;
}
function ConnectionCard(props: { readonly item: OperationsModel["connections"][number] }): ReactElement {
  const t = useT();
  return <article className="canvas-card" aria-label={props.item.title} tabIndex={0} data-agent-selection="row" data-agent-selection-id={props.item.id}><div className="canvas-card-body"><span className="row-status">{t(connectionStatuses[props.item.status])}</span><div className="plugin-logo-heading"><PluginLogo name={props.item.title} /><h3>{props.item.title}</h3></div><p>{props.item.scope}</p><p>{props.item.recovery}</p><a href="#plugins">{t("Inspect required plugins")}</a></div></article>;
}
function PluginCard(props: { readonly item: OperationsModel["plugins"][number] }): ReactElement {
  const t = useT();
  return <article className="canvas-card" aria-label={props.item.title} tabIndex={0} data-agent-selection="row" data-agent-selection-id={props.item.id}><div className="canvas-card-body"><span className="row-status">{t(pluginStatuses[props.item.status])}</span><h3>{props.item.title}</h3><p>{t('Version {version}', { version: props.item.version })}</p><p>{props.item.authority}</p><p>{props.item.recovery}</p><a href="#connections">{t("Inspect account connection")}</a></div></article>;
}
function ActivityCard(props: { readonly item: OperationsModel["activity"][number] }): ReactElement {
  const t = useT();
  return <article className="canvas-card" aria-label={props.item.title} tabIndex={0} data-agent-selection="row" data-agent-selection-id={props.item.operationId}><div className="canvas-card-body"><span className="row-status">{t(activityStatuses[props.item.status])}</span><h3>{props.item.title}</h3><p>{props.item.detail}</p>
    <details open><summary>{t("Operation, job and audit evidence")}</summary><code>{t('Operation: {id}', { id: props.item.operationId })}</code><code>{t('Job: {id}', { id: props.item.jobId ?? t("No job evidence supplied") })}</code><code>{t('Audit: {id}', { id: props.item.auditId ?? t("No audit evidence supplied") })}</code></details>
  </div></article>;
}
// Standard map callbacks are markup wrappers; no domain state is inferred here.
function renderGaps({ gaps }: { gaps: readonly string[] }): ReactElement[] {
  const items: ReactElement[] = [];
  for (const gap of gaps) items.push(<li key={gap}>{gap}</li>);
  return items;
}
function renderScopes({ scopes }: { scopes: readonly string[] }): ReactElement[] {
  const items: ReactElement[] = [];
  for (const scope of scopes) items.push(<span className="domain-scope" key={scope}>{scope}</span>);
  return items;
}
function activityFields(input: { item: OperationsModel["activity"][number] }): FilterableItem {
  return { status: input.item.status, text: [input.item.title, input.item.detail] };
}
function renderReport(item: ReportView): ReactElement { return <ReportCard key={item.id} item={item} />; }
function renderConnection(item: OperationsModel["connections"][number]): ReactElement { return <ConnectionCard key={item.id} item={item} />; }
function renderPlugin(item: OperationsModel["plugins"][number]): ReactElement { return <PluginCard key={item.id} item={item} />; }
function renderActivity(item: OperationsModel["activity"][number]): ReactElement { return <ActivityCard key={item.id} item={item} />; }
