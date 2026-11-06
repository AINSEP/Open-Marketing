import { ApprovalCard } from '../../../features/approve/index.js';
import { useConversionGrants } from '../model/conversion-grants.hooks.js';
import type { ConversionGrantRow } from '../model/conversion-grants.hooks.js';
import type { IntegrationsPageProps } from '../model/integrations.hooks.js';

/** Owner-managed conversion sharing beside Connections; exact cards remain server-owned. */
export function ConversionGrants(props: IntegrationsPageProps) {
  const grants = useConversionGrants(props);
  return <section className="settings-card" aria-label="Conversion sharing grants"><h2>Conversion sharing</h2>
    <p>Authorize sharing conversion data for these definitions with the destination plugin. Visitor consent is also required for every dispatch.</p>
    <p>Ask the assistant to choose the connected account and conversion definitions for your review.</p>
    <button type="button" onClick={props.onOpenChat} disabled={!props.onOpenChat} data-agent-element="conversion-sharing-assistant">Ask the assistant to set up conversion sharing</button>
    <button type="button" onClick={grants.refresh} disabled={grants.busy}>Refresh grants</button>
    {grants.pending && <p role="status">Request pending. Refresh grants after answering the card.</p>}
    {grants.error && <p role="alert" className="error-notice">{grants.error}</p>}
    {grants.notice && <p role="status">{grants.notice}</p>}
    {grants.card && <ApprovalCard key={grants.card.cardId} card={grants.card} api={props.api} runtime={props.runtime} sample={false} />}
    <ul aria-label="Conversion grants">{grants.rows.map(renderGrant)}</ul>
    {grants.cursor && <button type="button" onClick={grants.next} disabled={grants.busy || grants.pending}>Next grants</button>}
  </section>;
}

/** Bounded parsed data renders as text, with no executable plugin content. */
function renderGrant(row: ConversionGrantRow) {
  return <li key={row.grant.grantId}><h3>{row.grant.grantId} · {row.status}</h3>
    <p>{row.grant.destination} · {row.grant.connectionId} · {row.grant.accountId}</p>
    <p>Definitions: {row.grant.definitionIds.join(', ')} · Purpose: {row.grant.purpose} · Expires: {row.expires}</p>
    <button type="button" onClick={row.revoke} disabled={row.disabled} aria-label={'Revoke ' + row.grant.grantId}>Revoke</button>
  </li>;
}
