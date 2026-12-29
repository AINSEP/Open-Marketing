import { Button, Select, TextField } from '@jini-ai/ui-kit/react';
import type { RefCallback } from 'react';
import { useT } from '@jini-ai/ui';
import { useHashSelection } from '../../../shared/ui/hash-selection.hooks.js';
import { agentHandle, agentHandleSegment } from '@jini-ai/core/agent-handles';
/** Owner-only manifest forms; private credentials go directly to the authenticated server API. */
import { useIntegrations, useConnectionRow, useOAuthVendor, usePluginSecret, useMailProvider } from '../model/integrations.hooks.js';
import { OAuthHandoff, OAuthSetup, CredentialFields, useFilledForm } from '../../../entities/integrations/index.js';
import type { ConnectionRowProps, IntegrationsPageProps, OAuthVendorProps, PluginCardRow } from '../model/integrations.hooks.js';
import { ApprovalCard } from '../../../features/approve/index.js';
import { LeadConversionSetting } from './LeadConversionSetting.js';
import { ConversionGrants } from './ConversionGrants.js';
import { DraftsAndReviews } from './DraftsAndReviews.js';
import { MessageComposer } from './MessageComposer.js';
import { PluginLogo } from '../../../shared/ui/index.js';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import type { PluginLogoAsset } from '../../../shared/ui/plugin-logo.rules.js';

/** Advanced tools and saved mail selection are composed into Agent Plugins. */
export function AdvancedIntegrations(props: IntegrationsPageProps & { page: ReturnType<typeof useIntegrations>; mail: ReturnType<typeof useMailProvider> }) {
  const t = useT();
  const tab = useHashSelection({ page: '/addons/agent-plugins', key: 'tab' });
  return <section aria-label={t('Advanced')} data-agent-element="integrations-advanced">
    {tab === 'advanced' && <DraftsAndReviews {...props} />}
    <MailProviderCard mail={props.mail} />
    {props.page.messaging.length > 0 && <MessageComposer {...props} connections={props.page.messaging} connectionsError={props.page.messagingError} />}
    {!props.page.messaging.length && props.page.messagingError && <p role="status" className="error-notice">{props.page.messagingError}</p>}
    {props.page.conversionRows.map(renderConversionTools)}
    {tab === 'advanced' && <LeadConversionSetting api={props.api} runtime={props.runtime} />}
    {props.page.conversionRows.length > 0 && <ConversionGrants {...props} />}
  </section>;
}
function renderConversionTools(props: OAuthVendorProps) { return <ConversionTools key={props.pluginId} {...props} />; }
function ConversionTools(props: OAuthVendorProps) {
  const t = useT();
  return <section className="settings-card" data-shell-surface="card" aria-label={t('{name} conversion sharing', { name: props.label })} data-agent-element="integration-conversion-advanced"><h2>{t('{name} conversion sharing', { name: props.label })}</h2>
    <p>{t('Ask the assistant to configure conversion settings for this service.')}</p>
    <button type="button" onClick={props.onOpenChat} disabled={!props.onOpenChat} data-agent-element="integration-conversion-settings">{t('Ask the assistant to configure conversions')}</button>
  </section>;
}
// The kit exposes the native input ref but has no maxLength prop.
const applyMailFromLimit: RefCallback<HTMLInputElement> = input => { input?.setAttribute('maxlength', '254'); };

/** Labels and connection readiness come from the server's plugin declarations. */
export function MailProviderCard({ mail, showEmpty, embedded }: { mail: ReturnType<typeof useMailProvider>; showEmpty?: boolean; embedded?: boolean }) {
  const t = useT();
  if (!showEmpty && !mail.loadFailed && !mail.hasSavedSettings && !mail.settings?.candidates.length) return null;
  // Inside the Email sender card it is a plain group: no second card, and no heading repeating the field label.
  return <section className={embedded ? 'mail-provider-fields' : 'settings-card mail-provider-fields'} data-shell-surface={embedded ? undefined : 'card'} aria-label={t('Mail provider')} {...agentHandle({ handle: 'mail-provider' }, { label: t('Mail provider'), role: 'region' })}>{!embedded && <h2>{t('Mail provider')}</h2>}
    {mail.loadFailed ? <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t('Could not load the mail provider.')} retrying={mail.busy} onRetry={mail.refresh} /> : <MailProviderFields mail={mail} />}
  </section>;
}
function MailProviderFields({ mail }: { mail: ReturnType<typeof useMailProvider> }) {
  const t = useT();
  return <>
    <Select className="jini-input" label={t('Mail provider')} agentHandle={false} value={mail.selected} onValueChange={mail.change} disabled={mail.busy || !mail.settings}
      options={[{ value: '', label: t('None') }, ...mail.options]} />
    <TextField label={t('From address')} type="email" value={mail.alertFrom} onValueChange={mail.changeFrom} placeholder={t('Default from plugin')}
      ref={applyMailFromLimit} attrs={{ 'aria-describedby': 'mail-from-hint' }} disabled={mail.busy || !mail.settings} />
    <p id="mail-from-hint" className="muted">{t('Leave empty to use the sender address that comes with the provider.')}</p>
    <Button variant="secondary" className="om-minor-action" onPress={mail.resetFrom} disabled={mail.busy || !mail.settings}>{t('Use plugin default')}</Button>
    <div className="integration-actions"><Button onPress={mail.save} disabled={mail.busy || !mail.canSave}>{t('Save mail provider')}</Button>
      <Button variant="secondary" onPress={mail.refresh} disabled={mail.busy}>{t('Refresh mail providers')}</Button></div>
    <AddonApproval operation={mail.operation} />
    {mail.status && <p role="status">{mail.status}</p>}
  </>;
}
/** Narrow list-render ABI; no credential fields exist in the list contract. */
function renderConnection(logo: PluginLogoAsset | undefined, row: ConnectionRowProps) { return <ConnectionRow key={row.connection.connectionId} {...row} logo={logo} />; }
function ConnectionRow(props: ConnectionRowProps & { logo?: PluginLogoAsset }) {
  const t = useT();
  const row = useConnectionRow(props);
  return <li {...agentHandle({ handle: 'connection-row-' + agentHandleSegment({ value: props.connection.connectionId }) }, { label: row.label, role: 'region' })}><div className="plugin-logo-heading"><PluginLogo name={row.label} asset={props.logo} /><h2>{row.label}</h2></div><p>{row.status}</p>{row.webhooks.map(renderWebhook)}{row.copied && <p role="status">{row.copied}</p>}<button type="button" onClick={row.disconnect} disabled={props.busy || props.connection.status === 'disconnected'} data-action="integrations_disconnect" data-connection-id={props.connection.connectionId}>{t('Disconnect')}</button></li>;
}
/** Inbound callback URL for the vendor console, or setup guidance when the server cannot compute one. */
function renderWebhook(webhook: ReturnType<typeof useConnectionRow>['webhooks'][number]) {
  return <Webhook key={webhook.key} webhook={webhook} />;
}
function Webhook({ webhook }: { webhook: ReturnType<typeof useConnectionRow>['webhooks'][number] }) {
  const t = useT();
  if (!webhook.url) return <p className="muted">{t('Replies can’t arrive here yet, because Open Marketing has no public web address. You can still send messages.')}</p>;
  return <p data-agent-private="true">{t('Inbound webhook URL')} <code>{webhook.url}</code> <button type="button" onClick={webhook.copy}>{t('Copy webhook URL')}</button></p>;
}
/** Existing credential cards and connection actions, now inside their Agent Plugin row. */
export function PluginConnectionDetails(props: { plugin: ReturnType<typeof useOAuthVendor>; rows: readonly ConnectionRowProps[]; keysElsewhere?: boolean }) {
  const t = useT();
  return <div className="package-connection-details">
    {!props.keysElsewhere && props.plugin.cardRows.map(renderCard)}
    {!props.keysElsewhere && !props.plugin.cardRows.length && (props.plugin.busy ? <p role="status">{t('Loading connection options…')}</p> : <p>{t('Ask the assistant to help connect this service. Connection options are not available yet.')}</p>)}
    <ul>{props.rows.map(renderConnection.bind(null, props.plugin.logo))}</ul>
    {props.plugin.notice && <p role="status">{props.plugin.notice}</p>}{props.plugin.error && <p role="alert" className="error-notice">{props.plugin.error}</p>}
  </div>;
}
/** Keep credential setup on the owner surface; unsupported declarations only show guidance. */
function renderCard(row: PluginCardRow) {
  return <PluginCard key={row.credential.target} row={row} />;
}
function PluginCard({ row }: { row: PluginCardRow }) {
  const t = useT();
  // Resolve credential descriptor copy with parseDescriptorI18n at the manifest boundary when locales are declared.
  return <article aria-label={row.credential.label} data-agent-private="true">
    <div className="plugin-logo-heading"><PluginLogo name={row.label} asset={row.credential} /><h3>{row.credential.title}</h3></div><p>{row.credential.label}</p><p>{row.credential.intro}</p>
    {row.credential.keyHint && <p className="muted">{row.credential.keyHint}</p>}
    <a href={row.credential.helpUrl} target="_blank" rel="noopener noreferrer">{row.credential.helpLabel}</a>
    {row.credential.saveKind === 'oauth' && <OAuthSetup preflight={row.preflight} />}
    {row.credential.actionSupported ? <CardAction row={row} /> : <p>{t('Setup unavailable on this server.')}</p>}
  </article>;
}
/** One dispatch point selects the existing action by manifest save kind. */
function CardAction({ row }: { row: PluginCardRow }) {
  const t = useT();
  switch (row.credential.saveKind) {
    case 'oauth': return <div>
      {row.requiresClient && <p>{row.configured === null ? t('Client status unavailable') : row.configured ? t('Client configured') : t('Client configuration required')}</p>}
      {row.guidance && <p>{row.guidance}</p>}
      <div className="integration-actions"><button type="button" className="primary-button" onClick={row.signIn} disabled={row.busy || !row.canSignIn || row.awaitingOperation}>{t('Sign in with {name}', { name: row.label })}</button><button type="button" onClick={row.refresh} disabled={row.busy}>{t('Check {name} sign-in status', { name: row.label })}</button>
        {row.challenge && <OAuthHandoff url={row.challenge.authorizationUrl} name={row.label} copyLink={row.copyLink} />}</div>
      {row.card && <ApprovalCard key={row.card.cardId} card={row.card} api={row.api} runtime={row.runtime} sample={false} />}
    </div>;
    case 'oauth-client': return <ClientForm {...row} />;
    case 'api-key': case 'app-credentials': return <TokenForm {...row} />;
    case 'plugin-secret': return <PluginSecretForm {...row} />;
    default: return <p>{t('Setup unavailable on this server.')}</p>;
  }
}
/** Save stays off while the form is empty; clearing a stored configuration has its own button. */
function ClientForm(row: PluginCardRow) {
  const t = useT();
  const input = useFilledForm({ fields: row.fields });
  return <><form {...input.form} onSubmit={row.saveClient} data-private="true" data-agent-private="true">
    <CredentialFields fields={row.fields} /><div className="integration-actions"><button type="submit" disabled={row.busy || !input.filled}>{t('Save client configuration')}</button><button type="button" onClick={row.clearClient} disabled={row.busy} data-action="integrations_oauth_client_clear">{t('Clear client configuration')}</button></div>
  </form><AddonApproval operation={row.clear} /></>;
}
/** Save stays off while the form is empty; a stored token is replaced, never read back into it. */
function TokenForm(row: PluginCardRow) {
  const t = useT();
  const input = useFilledForm({ fields: row.fields });
  return <form {...input.form} onSubmit={row.submitConnection} data-private="true" data-agent-private="true">
    <CredentialFields fields={row.fields} /><button type="submit" className="primary-button" disabled={row.busy || !input.filled}>{t('Save token')}</button>
  </form>;
}
/** Only declared plugin-secret cards mount a secret status reader. */
function PluginSecretForm(props: PluginCardRow) {
  const t = useT();
  const field = usePluginSecret({ ...props, card: props.credential });
  const input = useFilledForm({ fields: field.fields });
  return <div><p role="status">{field.status}</p>
    <form {...input.form} onSubmit={field.submit} data-private="true" data-agent-private="true"><CredentialFields fields={field.fields} />
      <div className="integration-actions"><button type="submit" className="primary-button" disabled={field.busy || !input.filled}>{t('Save secret')}</button><button type="button" onClick={field.clear} disabled={field.busy} data-action="integrations_plugin_secret_clear">{t('Clear secret')}</button><button type="button" onClick={field.refresh} disabled={field.busy}>{t('Refresh secret status')}</button></div>
    </form>
    <AddonApproval operation={field.operation} />
  </div>;
}

export function AddonApproval({ operation }: { operation: ReturnType<typeof usePluginSecret>['operation'] }) {
  const t = useT();
  return operation.waiting ? <p role="status">{t('Updating add-ons…')}</p> : null;
}
