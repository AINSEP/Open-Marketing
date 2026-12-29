import { useT } from '@jini-ai/ui';
import { ApprovalCard } from '../../../features/approve/index.js';
import { useConversionGrants } from '../model/conversion-grants.hooks.js';
import type { ConversionGrantRow } from '../model/conversion-grants.hooks.js';
import type { IntegrationsPageProps } from '../model/integrations.hooks.js';

/** Owner-managed conversion sharing beside Connections; exact cards remain server-owned. */
export function ConversionGrants(props: IntegrationsPageProps) {
  const t = useT();
  const grants = useConversionGrants(props);
  return <section className="settings-card" data-shell-surface="card" aria-label={t('Conversion sharing grants')}><h2>{t('Conversion sharing')}</h2>
    <p>{t('Authorize sharing conversion data for these definitions with the destination plugin. Visitor consent is required each time data is sent.')}</p>
    <p>{t('Ask the assistant to choose the connected account and conversion definitions for your review.')}</p>
    <button type="button" onClick={props.onOpenChat} disabled={!props.onOpenChat} data-agent-element="conversion-sharing-assistant">{t('Ask the assistant to set up conversion sharing')}</button>
    <button type="button" onClick={grants.refresh} disabled={grants.busy}>{t('Refresh grants')}</button>
    {grants.pending && <p role="status">{t('Request pending. Refresh grants after answering the card.')}</p>}
    {grants.error && <p role="alert" className="error-notice">{grants.error}</p>}
    {grants.notice && <p role="status">{grants.notice}</p>}
    {grants.card && <ApprovalCard key={grants.card.cardId} card={grants.card} api={props.api} runtime={props.runtime} sample={false} />}
    <ul aria-label={t('Conversion grants')}>{grants.rows.map(renderGrant)}</ul>
    {grants.cursor && <button type="button" onClick={grants.next} disabled={grants.busy || grants.pending}>{t('Next grants')}</button>}
  </section>;
}

/** Bounded parsed data renders as text, with no executable plugin content. */
function renderGrant(row: ConversionGrantRow) {
  return <Grant key={row.grant.grantId} row={row} />;
}
function Grant({ row }: { row: ConversionGrantRow }) {
  const t = useT();
  return <li {...agentHandle({ handle: 'conversion-grant-row-' + agentHandleSegment({ value: row.grant.grantId }) }, { label: row.grant.grantId, role: 'region' })}><h3>{row.grant.grantId} · {row.status}</h3>
    <p>{row.grant.destination} · {row.grant.connectionId} · {row.grant.accountId}</p>
    <p>{t('Definitions: {definitions} · Purpose: {purpose} · Expires: {date}', { definitions: row.grant.definitionIds.join(', '), purpose: row.grant.purpose, date: row.expires })}</p>
    <button type="button" onClick={row.revoke} disabled={row.disabled} aria-label={t('Revoke {id}', { id: row.grant.grantId })}>{t('Revoke')}</button>
  </li>;
}
import { agentHandle, agentHandleSegment } from '@jini-ai/core/agent-handles';
