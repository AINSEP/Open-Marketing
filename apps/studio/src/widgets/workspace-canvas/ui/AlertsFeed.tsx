import { useI18n, useT } from '@jini-ai/ui';
import { agentHandle, agentHandleSegment } from '@jini-ai/core/agent-handles';
import type { ReactElement } from 'react';
import { useAlertsFeed } from './AlertsFeed.hooks.js';
import type { AlertRowProps, AlertsFeedProps } from './AlertsFeed.hooks.js';
import './alerts-feed.css';
import { NeedsYou } from './NeedsYou.js';

/** Activity's durable server alert feed; callbacks and projection stay in its hook.
 * @example <AlertsFeed api={api} runtime={runtime} />
 */
export function AlertsFeed(props: AlertsFeedProps): ReactElement {
  const t = useT();
  const feed = useAlertsFeed(props);
  return <section className="canvas-card alerts-feed" data-shell-surface="card" aria-label={t("Alerts")}>
    <div className="canvas-card-body">
      <div className="section-heading"><button type="button" onClick={feed.refresh} disabled={feed.busy}>{t("Refresh alerts")}</button></div>
      <NeedsYou api={props.api} runtime={props.runtime} revision={feed.revision} onQueueFailure={feed.reportQueueFailure} />
      {feed.rows.map(renderAlert)}
      {feed.loaded && feed.rows.length === 0 && <p>{t("No alerts")}</p>}
      {feed.busy && <p role="status">{t("Loading alerts…")}</p>}
      {feed.status && <p role="status">{feed.status}</p>}
      {feed.hasMore && <button type="button" onClick={feed.loadMore} disabled={feed.busy}>{t("Load more alerts")}</button>}
    </div>
  </section>;
}

function renderAlert(row: AlertRowProps): ReactElement {
  return <AlertCard key={row.noticeId} row={row} />;
}

function AlertCard({ row }: { row: AlertRowProps }): ReactElement {
  const t = useT();
  const id = agentHandleSegment({ value: row.noticeId });
  return <article aria-label={row.title} tabIndex={0} data-agent-selection="row" data-agent-selection-id={row.noticeId} {...agentHandle({ handle: 'alert-row-' + id }, { label: row.title, role: 'region' })}>
    <h3>{row.title}</h3><p>{row.createdAt}</p>
    {row.diagnostics && <p><a href="/observability">{t("Open Observability")}</a></p>}
    {row.lead && <LeadNotice lead={row.lead} id={id} />}
    {row.pause && <div><p>{row.pause.campaign}</p><p>{row.pause.text}</p></div>}
    {row.reminder && <div><p>{row.reminder.title}</p>{row.reminder.body !== row.reminder.title && <p>{row.reminder.body}</p>}</div>}
    {row.onOpenChat && <p><button type="button" data-agent-element={'alert-chat-' + id} data-agent-role="button" onClick={row.onOpenChat}>{t("Open chat")}</button></p>}
    {row.weekly && <WeeklyReport report={row.weekly} />}
    <p>{row.onAcknowledge ? <button type="button" data-agent-element={'alert-acknowledge-' + id} data-agent-role="button" onClick={row.onAcknowledge} disabled={row.busy}>{t("Acknowledge")}</button>
      : row.acknowledged ? t("Acknowledged") : t("Awaiting acknowledgement")}</p>
  </article>;
}

/** Where the enquiry came from, a way to open it, and the drafted answer. */
function LeadNotice({ lead, id }: { lead: NonNullable<AlertRowProps['lead']>; id: string }): ReactElement {
  const t = useT();
  return <div>
    <p>{lead.source}{lead.href && <> · <a href={lead.href} data-agent-element={'alert-lead-' + id} data-agent-role="link">{t('Open lead')}</a></>}</p>
    <p>{t('Suggested reply')}</p>
    <blockquote>{lead.replyDraft}</blockquote>
  </div>;
}

/** Existing feed notice detail; all formatting and callbacks stay in the hook module. */
// JINI gap: NativeDataTable has no table accessible-name or campaign row-header props.
function WeeklyReport(props: { report: NonNullable<AlertRowProps['weekly']> }): ReactElement {
  const { t, locale } = useI18n();
  return <div>
    <p>{props.report.period} · {props.report.currency} · {props.report.timezone}</p>
    <p>{t('{coverage} · Missing days: {days}', { coverage: props.report.coverage, days: props.report.missingDays })}</p>
    {props.report.observations.map(renderObservation)}
    <table aria-label={t("Weekly campaign results")}><thead><tr>
      <th scope="col">{t("Campaign")}</th><th scope="col">{t("Spend")}</th><th scope="col">{t("Clicks")}</th><th scope="col">{t("Impressions")}</th>
      <th scope="col">{t("Conversions (reported by platform)")}</th><th scope="col">{t("Leads (OM-verified)")}</th>
    </tr></thead><tbody>{props.report.campaigns.map(renderCampaign)}</tbody></table>
    {props.report.omittedCampaigns > 0 && <p>{t('{count} additional campaigns omitted', { count: new Intl.NumberFormat(locale).format(props.report.omittedCampaigns) })}</p>}
    <p>{t('Unattributed enquiries (workspace-wide): {count}', { count: props.report.unattributed })}</p>
  </div>;
}
const renderObservation = ((text: string) => <p key={text}>{text}</p>) satisfies Parameters<string[]['map']>[0];
function renderCampaign(row: NonNullable<AlertRowProps['weekly']>['campaigns'][number]): ReactElement {
  return <tr key={row.id}><th scope="row">{row.id}</th><td>{row.spend}</td><td>{row.clicks}</td><td>{row.impressions}</td>
    <td>{row.conversions}</td><td>{row.leads}</td></tr>;
}
