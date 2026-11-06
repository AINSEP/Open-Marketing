/** Owner-only manifest forms; private credentials go directly to the authenticated server API. */
import { useIntegrations, useConnectionRow, useOAuthVendor, usePluginSecret, useMailProvider } from '../model/integrations.hooks.js';
import type { ConnectionRowProps, IntegrationsPageProps, OAuthVendorProps, PluginCardRow } from '../model/integrations.hooks.js';
import { ApprovalCard } from '../../../features/approve/index.js';
import { ConversionGrants } from './ConversionGrants.js';
import { MessageComposer } from './MessageComposer.js';

/** Advanced tools are composed into Agent Plugins only when a connected capability is usable. */
export function AdvancedIntegrations(props: IntegrationsPageProps & { page: ReturnType<typeof useIntegrations>; mail: ReturnType<typeof useMailProvider> }) {
  return <section aria-label="Advanced" data-agent-element="integrations-advanced">
    <MailProviderCard mail={props.mail} />
    {props.page.messaging.length > 0 && <MessageComposer {...props} connections={props.page.messaging} connectionsError={props.page.messagingError} />}
    {props.page.conversionRows.map(renderConversionTools)}
    {props.page.conversionRows.length > 0 && <ConversionGrants {...props} />}
  </section>;
}
function renderConversionTools(props: OAuthVendorProps) { return <ConversionTools key={props.pluginId} {...props} />; }
function ConversionTools(props: OAuthVendorProps) {
  return <section className="settings-card" aria-label={props.label + ' conversion sharing'} data-agent-element="integration-conversion-advanced"><h2>{props.label} conversion sharing</h2>
    <p>Ask the assistant to configure conversion settings for this service.</p>
    <button type="button" onClick={props.onOpenChat} disabled={!props.onOpenChat} data-agent-element="integration-conversion-settings">Ask the assistant to configure conversions</button>
  </section>;
}
/** Labels and connection readiness come from the server's plugin declarations. */
function MailProviderCard({ mail }: { mail: ReturnType<typeof useMailProvider> }) {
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
/** Existing credential cards and connection actions, now inside their Agent Plugin row. */
export function PluginConnectionDetails(props: { plugin: ReturnType<typeof useOAuthVendor>; rows: readonly ConnectionRowProps[] }) {
  return <div className="package-connection-details">
    {props.plugin.cardRows.map(renderCard)}
    {!props.plugin.cardRows.length && (props.plugin.busy ? <p role="status">Loading connection options…</p> : <p>Ask the assistant to help connect this service. Connection options are not available yet.</p>)}
    <ul>{props.rows.map(renderConnection)}</ul>
    {props.plugin.notice && <p role="status">{props.plugin.notice}</p>}{props.plugin.error && <p role="alert" className="error-notice">{props.plugin.error}</p>}
  </div>;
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
