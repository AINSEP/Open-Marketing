import { Notice, RemixIcon, SettingsDialogShell, useT } from '@jini-ai/ui';
import { Button } from '@jini-ai/ui-kit/react';
import type { AddonSummary, CredentialCard } from '@open-marketing/contracts';
import { ApprovalCard } from '../../features/approve/index.js';
import { usePluginOAuth } from '../../shared/api/plugin-oauth.hooks.js';
import { OAuthHandoff, OAuthSetup } from '../../shared/integrations/OAuthSetup.js';
import { CredentialFields } from '../../shared/integrations/CredentialFields.js';
import { PluginLogo } from '../../shared/ui/index.js';
import { RetryButton } from '../../shared/ui/RetryButton.js';
import { cardFields, submitOAuthClient } from '../../shared/integrations/credential-form.js';
import { loadFailure, useApiKeysDialog, useKeyForm } from './ApiKeysDialog.hooks.js';
import type { KeysHost, UpdateKey } from './ApiKeysDialog.hooks.js';
import { useFilledForm } from '../../shared/integrations/filled-form.hooks.js';
import { pluginDisplayName } from './api-keys.rules.js';
import type { KeyCard, KeysRow, KeysRowFailure } from './api-keys.rules.js';

type RowProps = KeysHost & { row: KeysRow; update: UpdateKey };
type FormProps = Omit<RowProps, 'row'> & { row: KeyCard };

export function ApiKeysDialog(props: KeysHost & { close(): void; leave(): void }) {
  const t = useT();
  const dialog = useApiKeysDialog(props);
  return <dialog {...dialog.props} data-agent-private="true" onKeyDown={dialog.keyDown}>
    <SettingsDialogShell presentation="inline" fullscreenEnabled={false} defaultSidebarCollapsed className="jini-tabbed-dialog--inline"
      dialogAriaLabelledBy={dialog.titleId} labels={{ kicker: '' }}
      chromeExtra={<button type="button" className="jini-tabbed-dialog-chrome-btn" onClick={props.close} aria-label={t('Close API keys')} data-jini-autofocus><RemixIcon name="close-line" size={18} /></button>}
      tabs={[{ id: 'api-keys', label: t('API keys'), panel: <div className="om-keys-content">
        {dialog.message && <p role="status">{t(dialog.message)}</p>}
        {dialog.message === loadFailure && <RetryButton onRetry={dialog.reload} />}
        <ul>
          {dialog.rows.map(renderRow.bind(null, { ...props, update: dialog.update }))}
          {dialog.failures.map(renderFailedRow.bind(null, dialog.retryRow))}
          {dialog.pending.map(renderPendingRow)}
        </ul>
      </div> }]} />
    <footer><a href="#/addons/agent-plugins" onClick={props.leave}>{t('Open Plugins')}</a></footer>
  </dialog>;
}

function renderPendingRow(plugin: AddonSummary) {
  return <li key={plugin.id} aria-busy="true"><h3>{pluginDisplayName({ plugin })}</h3><span className="om-keys-skeleton" aria-hidden="true" /></li>;
}

type Retry = (plugin: AddonSummary) => Promise<void>;
function renderFailedRow(retry: Retry, failure: KeysRowFailure) {
  return <FailedRow key={failure.plugin.id} {...failure} retry={retry} />;
}

function FailedRow({ plugin, retry }: KeysRowFailure & { retry: Retry }) {
  const t = useT();
  return <li>
    <h3>{pluginDisplayName({ plugin })}</h3>
    <p role="status">{t('Credential status could not be loaded.')}</p>
    <RetryButton onRetry={() => { void retry(plugin); }} />
  </li>;
}

function renderRow(props: Omit<RowProps, 'row'>, row: KeysRow) {
  return <li key={row.plugin.id}><div className="plugin-logo-heading"><PluginLogo name={row.plugin.name} asset={row.logo} /><h3>{row.plugin.name}</h3></div>
    {row.cards.map(renderCard.bind(null, props))}
    <OAuthActions {...props} row={row} />
  </li>;
}

function renderCard(props: Omit<FormProps, 'row'>, row: KeyCard) {
  if (row.card.saveKind === 'oauth' || row.card.saveKind === 'oauth-client') return null;
  return <KeyForm key={row.card.target} {...props} row={row} />;
}

function CardHelp({ card }: { card: CredentialCard }) {
  return <a href={card.helpUrl} target="_blank" rel="noopener noreferrer">{card.helpLabel}</a>;
}

function KeyStatus({ saved }: { saved: boolean | null }) {
  const t = useT();
  if (saved === null) return <span>{t('Status unavailable')}</span>;
  return <span>{saved ? t('Saved') : t('Not set')}</span>;
}

function KeyForm(props: FormProps) {
  const t = useT();
  const { card, saved } = props.row;
  const form = useKeyForm({ ...props, addons: props.api.addons! });
  const input = useFilledForm({ fields: form.fields });
  return <section aria-label={card.label}>
    <p className="om-keys-status"><KeyStatus saved={saved} /> <CardHelp card={card} /></p>
    <form {...input.form} onSubmit={form.submit} data-private="true" data-agent-private="true">
      <fieldset disabled={form.busy || !form.fields.length || !card.actionSupported}>
        <CredentialFields fields={form.fields} onBlur={card.saveKind === 'api-key' && !card.tokenPattern ? form.checkFormat : undefined} />
        {form.warning && <p role="status">{t('Double-check the API key format.')}</p>}
        <Button type="submit" className="primary-button" agentHandle={false} disabled={!input.filled}>{t('Save')}</Button>
      </fieldset>
    </form>
    {form.outcome && <Notice outcome={{ ...form.outcome, message: t(form.outcome.message) }} />}
  </section>;
}

function OAuthActions(props: RowProps) {
  const oauth = props.row.cards.find(isOAuth);
  const client = props.row.cards.find(isOAuthClient);
  return oauth || client ? <OAuthSection {...props} oauth={oauth} client={client} /> : null;
}

function isOAuth(row: KeyCard) { return row.card.saveKind === 'oauth'; }
function isOAuthClient(row: KeyCard) { return row.card.saveKind === 'oauth-client'; }

function OAuthSection(props: RowProps & { oauth?: KeyCard; client?: KeyCard }) {
  const t = useT();
  const flow = usePluginOAuth({ ...props, pluginId: props.row.plugin.id, initial: props.row.status });
  return <section aria-label={props.oauth?.card.label ?? props.client?.card.label}>
    {props.oauth && <>
      <p className="om-keys-status">{flow.connected || props.oauth.saved
        ? <span>{t('Sign-in saved, not verified')}</span> : <KeyStatus saved={props.oauth.saved} />} <CardHelp card={props.oauth.card} /></p>
      <OAuthSetup preflight={flow.preflight} />
      <div className="integration-actions">
        <button type="button" className="primary-button" onClick={flow.signIn} disabled={!flow.canSignIn || flow.busy || flow.awaitingOperation}>{t('Connect')}</button>
        {flow.challenge && <OAuthHandoff url={flow.challenge.authorizationUrl} name={props.row.plugin.name} copyLink={flow.copyLink} />}
        {flow.awaitingOperation && <button type="button" onClick={flow.refresh} disabled={flow.busy}>{t('Check sign-in status')}</button>}
      </div>
      {flow.card && <ApprovalCard key={flow.card.cardId} card={flow.card} api={props.api} runtime={props.runtime} sample={false} />}
    </>}
    {props.client?.card.actionSupported && (!flow.configured || (flow.preflight?.status === 'not_configured' && flow.preflight.reason === 'client_required')) && <OAuthClientForm card={props.client.card} busy={flow.busy} saveClient={flow.saveClient} />}
    {flow.notice && <p role="status">{t(flow.notice)}</p>}
    {flow.error && <p role="alert">{t(flow.error)}</p>}
  </section>;
}

function OAuthClientForm(props: { card: CredentialCard; busy: boolean; saveClient: ReturnType<typeof usePluginOAuth>['saveClient'] }) {
  const t = useT();
  const fields = cardFields({ ...props, prefix: 'api-keys-' });
  const input = useFilledForm({ fields });
  return <form {...input.form} onSubmit={submitOAuthClient(props)} data-private="true" data-agent-private="true">
    <p className="om-keys-status"><KeyStatus saved={false} /> <CardHelp card={props.card} /></p>
    <fieldset disabled={props.busy}>
      <CredentialFields fields={fields} />
      <Button type="submit" className="primary-button" agentHandle={false} disabled={!input.filled}>{t('Save')}</Button>
    </fieldset>
  </form>;
}
