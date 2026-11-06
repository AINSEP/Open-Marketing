/** Owner-only manifest forms; private credentials go directly to the authenticated server API. */
import { useIntegrations, useConnectionRow, useOAuthVendor, usePluginSecret, useMailProvider, useConversionSettings } from '../model/integrations.hooks.js';
import type { ConnectionRowProps, IntegrationsPageProps, OAuthVendorProps, PluginCardRow } from '../model/integrations.hooks.js';
import { ApprovalCard } from '../../../features/approve/index.js';
import { ConversionGrants } from './ConversionGrants.js';
import { MessageComposer } from './MessageComposer.js';
import { PageTabs, PageTabIcon } from '../../../shared/ui/index.js';

export function IntegrationsPage(props: IntegrationsPageProps) {
  const page = useIntegrations(props);
  return <section data-page="addons-integrations" aria-label="Integrations">
    <PageTabs page="/addons/integrations" tabs={[
      { id: 'connect', label: 'Connect', icon: <PageTabIcon path="M9 2v6 M15 2v6 M6 8h12v5a6 6 0 0 1-12 0z M12 19v3" />, content: <>
    <p>Choose a service to connect, or ask the assistant to help you set it up.</p>
    <button type="button" className="integration-ask-connect" onClick={props.onOpenChat} disabled={!props.onOpenChat} data-agent-element="integrations-ask-connect">Ask the assistant to connect</button>
    <div className="integration-grid">{page.pluginRows.map(renderPlugin)}</div>
    <section className="settings-card" aria-label="Connections"><h2>Connections</h2>
      <button type="button" onClick={page.refresh} disabled={page.busy} data-action="integrations_list">Refresh connections</button>
      {page.updating && <p role="status">Updating connection…</p>}
      {page.loading && !page.updating && <p role="status">Loading connections…</p>}
      {page.error && <p role="alert" className="error-notice">{page.error}</p>}
      {page.notice && <p role="status">{page.notice}</p>}
      {!page.items.length && !page.error && !page.loading && <p>Connected accounts will appear here. Choose a service above to get started.</p>}
      <ul>{page.rows.map(renderConnection)}</ul>
      {page.cursor && <button type="button" onClick={page.next} disabled={page.busy} data-action="integrations_list">Next page</button>}
    </section>
      </> },
      { id: 'advanced', label: 'Advanced', icon: <PageTabIcon path="m8 7-5 5 5 5 M16 7l5 5-5 5 M14 4l-4 16" />, content: <>
    {page.items.some(isSavedConnection) ? <section aria-label="Advanced" data-agent-element="integrations-advanced">
      <MailProviderCard {...props} />
      {page.messaging.length > 0 && <MessageComposer {...props} connections={page.messaging} connectionsError={page.messagingError} />}
    </section> : <p>Connect a service to use advanced settings.</p>}
      </> },
    ]} />
  </section>;
}
function isSavedConnection(row: ConnectionRowProps['connection']) { return row.status === 'saved'; }
/** Labels and connection readiness come from the server's plugin declarations. */
function MailProviderCard(props: IntegrationsPageProps) {
  const mail = useMailProvider(props);
  if (!mail.settings?.candidates.some(isConnectedMail)) return null;
  return <section className="settings-card" aria-label="Mail provider"><h2>Mail provider</h2>
    <label>Mail provider<select value={mail.selected} onChange={mail.change} disabled={mail.busy || !mail.settings}>
      <option value="">None</option>
      {mail.stale && <option value={mail.settings?.selected ?? ''}>{mail.settings?.selected} (Unavailable)</option>}
      {mail.settings?.candidates.map(renderMailCandidate)}
    </select></label>
    <label>From address<input type="email" maxLength={254} value={mail.alertFrom} onChange={mail.changeFrom} placeholder="Default from plugin" aria-describedby="mail-from-hint" disabled={mail.busy || !mail.settings} /></label>
    <p id="mail-from-hint" className="muted">Default from plugin when empty.</p>
    <button type="button" onClick={mail.resetFrom} disabled={mail.busy || !mail.settings}>Use plugin default</button>
    <div className="integration-actions"><button type="button" onClick={mail.save} disabled={mail.busy || !mail.settings}>Save mail provider</button><button type="button" onClick={mail.refresh} disabled={mail.busy}>Refresh mail providers</button></div>
    {mail.status && <p role="status">{mail.status}</p>}
  </section>;
}
function isConnectedMail(row: NonNullable<ReturnType<typeof useMailProvider>['settings']>['candidates'][number]) { return row.status === 'connected'; }
/** Native option rendering ABI; no provider-specific labels or connection policy. */
function renderMailCandidate(row: NonNullable<ReturnType<typeof useMailProvider>['settings']>['candidates'][number]) {
  return <option key={row.pluginId} value={row.pluginId}>{row.label} ({row.status === 'connected' ? 'Connected' : 'Not connected'})</option>;
}
/** Narrow list-render ABI; no credential fields exist in the list contract. */
function renderConnection(row: ConnectionRowProps) { return <ConnectionRow key={row.connection.connectionId} {...row} />; }
function ConnectionRow(props: ConnectionRowProps) {
  const row = useConnectionRow(props);
  return <li><h2>{row.label}</h2><p>{row.status}</p>{row.webhooks.map(renderWebhook)}{row.copied && <p role="status">{row.copied}</p>}<button type="button" onClick={row.disconnect} disabled={props.busy || props.connection.status === 'disconnected'} data-action="integrations_disconnect" data-connection-id={props.connection.connectionId}>Disconnect</button></li>;
}
/** Inbound callback URL for the vendor console, or setup guidance when the server cannot compute one. */
function renderWebhook(webhook: ReturnType<typeof useConnectionRow>['webhooks'][number]) {
  if (!webhook.url) return <p key={webhook.key} className="muted">Webhook URL unavailable: set OM_PUBLIC_ORIGIN / bind the account</p>;
  return <p key={webhook.key}>Inbound webhook URL <code>{webhook.url}</code> <button type="button" onClick={webhook.copy}>Copy webhook URL</button></p>;
}
function renderPlugin(props: OAuthVendorProps) { return <PluginCards key={props.pluginId} {...props} />; }
/** One plugin owns its status read and existing policy-controlled OAuth lifecycle. */
function PluginCards(props: OAuthVendorProps) {
  const plugin = useOAuthVendor(props);
  const conversions = useConversionSettings(props);
  if (!plugin.cardRows.length && !plugin.error) return null;
  return <section className="settings-card integration-item" aria-label={props.label + ' integration'}>
    <div className="package-row"><div className="package-detail"><h2>{props.label}</h2></div>
      <div className="package-actions"><span className="integration-status">{plugin.connectionStatus}</span>
        <button type="button" onClick={plugin.connect} aria-label={'Connect ' + props.label} aria-expanded={plugin.expanded} data-agent-element="integration-connect">Connect</button>
      </div>
    </div>
    {plugin.expanded && <div>{plugin.cardRows.map(renderCard)}{!plugin.cardRows.length && <p>Ask the assistant to help connect this service. Connection options are not available yet.</p>}</div>}
    {conversions.declaration && plugin.hasSavedConnection && <details>
      <summary data-agent-element="integration-conversion-advanced">Advanced</summary>
      <p>Ask the assistant to configure conversion settings for this service.</p>
      <button type="button" onClick={props.onOpenChat} disabled={!props.onOpenChat} data-agent-element="integration-conversion-settings">Ask the assistant to configure conversions</button>
      <ConversionGrants {...props} />
    </details>}
    {plugin.notice && <p role="status">{plugin.notice}</p>}{plugin.error && <p role="alert" className="error-notice">{plugin.error}</p>}
  </section>;
}
/** Render only approved public guidance; unsupported declarations have no form or action. */
function renderCard(row: PluginCardRow) {
  return <article key={row.credential.target} aria-label={row.credential.label}>
    <h3>{row.credential.title}</h3><p>{row.credential.label}</p><p>{row.credential.intro}</p>
    {row.credential.keyHint && <p className="muted">{row.credential.keyHint}</p>}
    <a href={row.credential.helpUrl} target="_blank" rel="noopener noreferrer">{row.credential.helpLabel}</a>
    {row.credential.actionSupported ? renderCardAction(row) : <p>Setup unavailable on this server.</p>}
  </article>;
}
/** One dispatch point selects the existing action by manifest save kind. */
function renderCardAction(row: PluginCardRow) {
  switch (row.credential.saveKind) {
    case 'oauth': return <div>
      <p>{row.configured === null ? 'Client status unavailable' : row.configured ? 'Client configured' : 'Client configuration required'}</p>
      {row.guidance && <p>{row.guidance}</p>}
      <div className="integration-actions"><button type="button" className="primary-button" onClick={row.signIn} disabled={row.busy || !row.configured || row.awaitingOperation}>Sign in with {row.label}</button><button type="button" onClick={row.refresh} disabled={row.busy}>Check {row.label} sign-in status</button>
        {row.challenge && <a href={row.challenge.authorizationUrl} target="_blank" rel="noopener noreferrer">Continue to {row.label}</a>}</div>
      {row.card && <ApprovalCard key={row.card.cardId} card={row.card} api={row.api} runtime={row.runtime} sample={false} />}
    </div>;
    case 'oauth-client': return <form onSubmit={row.saveClient} data-private="true" data-agent-private="true">
      {row.fields.map(renderField)}<div className="integration-actions"><button type="submit" disabled={row.busy}>Save client configuration</button><button type="button" onClick={row.clearClient} disabled={row.busy}>Clear client configuration</button></div>
    </form>;
    case 'api-key': case 'app-credentials': return <form onSubmit={row.submitConnection} data-action="integrations_connect" data-private="true" data-agent-private="true">
      {row.fields.map(renderField)}<button type="submit" className="primary-button" disabled={row.busy} data-action="integrations_connect">Save token</button>
    </form>;
    case 'plugin-secret': return <PluginSecretForm {...row} />;
    default: return <p>Setup unavailable on this server.</p>;
  }
}
/** Hooks prepare uncontrolled inputs; credential fields stay private, declared settings are public. */
function renderField(field: PluginCardRow['fields'][number] & { defaultValue?: string; nonSecret?: boolean }) {
  return <label key={field.id + (field.defaultValue ?? '')} htmlFor={field.id}>{field.label}<input id={field.id} name={field.name} type={field.inputType} maxLength={field.maxLength} autoComplete="off" defaultValue={field.defaultValue} required={field.required} disabled={field.busy} aria-describedby={field.hint ? field.id + '-hint' : undefined} data-private={field.nonSecret ? undefined : true} data-agent-private={field.nonSecret ? undefined : true} />{field.hint && <span id={field.id + '-hint'} className="muted">{field.hint}</span>}</label>;
}
/** Only declared plugin-secret cards mount a secret status reader. */
function PluginSecretForm(props: PluginCardRow) {
  const field = usePluginSecret({ ...props, card: props.credential });
  return <div><p role="status">{field.status}</p>
    <form onSubmit={field.submit} data-private="true" data-agent-private="true">{field.fields.map(renderField)}
      <div className="integration-actions"><button type="submit" className="primary-button" disabled={field.busy}>Save secret</button><button type="button" onClick={field.clear} disabled={field.busy}>Clear secret</button><button type="button" onClick={field.refresh} disabled={field.busy}>Refresh secret status</button></div>
    </form>
  </div>;
}
