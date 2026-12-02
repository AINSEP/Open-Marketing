import { RemixIcon, SecretInput, useT } from '@jini-ai/ui';
import type { CredentialCard } from '@open-marketing/contracts';
import { ApprovalCard } from '../../features/approve/index.js';
import { usePluginOAuth } from '../../shared/api/plugin-oauth.hooks.js';
import { keyFields, useApiKeysDialog, useKeyForm, useOAuthClientForm } from './ApiKeysDialog.hooks.js';
import type { KeysHost, UpdateKey } from './ApiKeysDialog.hooks.js';
import { usesCredentialConnection } from './api-keys.rules.js';
import type { KeyCard, KeysRow } from './api-keys.rules.js';

type RowProps = KeysHost & { row: KeysRow; update: UpdateKey };
type FormProps = Omit<RowProps, 'row'> & { row: KeyCard };

export function ApiKeysDialog(props: KeysHost & { close(): void }) {
  const t = useT();
  const dialog = useApiKeysDialog(props);
  return <dialog className="om-keys-dialog" ref={dialog.ref} aria-labelledby={dialog.titleId} onCancel={dialog.cancel} onKeyDown={dialog.keyDown}>
    <header className="jini-chat-settings-header"><h2 id={dialog.titleId}>{t('API keys')}</h2>
      <button type="button" onClick={props.close} aria-label={t('Close API keys')}><RemixIcon name="close-line" size={18} /></button>
    </header>
    <div className="jini-chat-settings-body om-keys-content">
      {dialog.message && <p role="status">{t(dialog.message)}</p>}
      <ul>{dialog.rows.map(renderRow.bind(null, { ...props, update: dialog.update }))}</ul>
    </div>
    <footer><a href="#/addons/agent-plugins" onClick={props.close}>{t('Open Plugins')}</a></footer>
  </dialog>;
}

function renderRow(props: Omit<RowProps, 'row'>, row: KeysRow) {
  return <li key={row.plugin.id}><h3>{row.plugin.name}</h3>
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
  return <section aria-label={card.label}>
    <p className="om-keys-status"><KeyStatus saved={saved} /> <CardHelp card={card} /></p>
    <form onSubmit={form.submit} data-private="true" data-agent-private="true">
      <fieldset disabled={form.busy || !form.fields.length || !card.actionSupported}>
        {form.fields.map(renderField.bind(null, { onBlur: card.saveKind === 'api-key' && !card.tokenPattern ? form.checkFormat : undefined }))}
        {form.warning && <p role="status">{t('Double-check the API key format.')}</p>}
        <button type="submit" className="primary-button">{t('Save')}</button>
      </fieldset>
    </form>
    {form.message && <p role="status">{t(form.message)}</p>}
  </section>;
}

function renderField({ onBlur }: { onBlur?: ReturnType<typeof useKeyForm>['checkFormat'] }, field: ReturnType<typeof keyFields>['fields'][number]) {
  const input = { id: field.id, name: field.name, maxLength: field.maxLength, required: field.required, spellCheck: false,
    'data-private': true, 'data-agent-private': true, 'aria-describedby': field.hint ? field.id + '-hint' : undefined };
  return <div key={field.id} className="om-key-field"><label htmlFor={field.id}>{field.label}</label>
    {field.inputType === 'password'
      ? <SecretInput {...input} label={field.label} revealed={false} autoComplete="new-password" onBlur={onBlur} />
      : <input {...input} type={field.inputType} autoComplete="off" />}
    {field.hint && <span className="muted" id={field.id + '-hint'}>{field.hint}</span>}
  </div>;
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
    {props.client?.card.actionSupported && !flow.configured && <OAuthClientForm card={props.client.card} busy={flow.busy} saveClient={flow.saveClient} />}
    {props.oauth && <>
      <p className="om-keys-status">{flow.connected || (props.oauth.saved && !props.row.status.credentialCards.some(usesCredentialConnection))
        ? <span>{t('Connected')}</span> : <KeyStatus saved={props.oauth.saved} />} <CardHelp card={props.oauth.card} /></p>
      <div className="integration-actions">
        <button type="button" className="primary-button" onClick={flow.signIn} disabled={!flow.canSignIn || flow.busy || flow.awaitingOperation}>{t('Connect')}</button>
        {flow.challenge && <a href={flow.challenge.authorizationUrl} target="_blank" rel="noopener noreferrer">{t('Continue to {name}', { name: props.row.plugin.name })}</a>}
        {flow.awaitingOperation && <button type="button" onClick={flow.refresh} disabled={flow.busy}>{t('Check sign-in status')}</button>}
      </div>
      {flow.card && <ApprovalCard key={flow.card.cardId} card={flow.card} api={props.api} runtime={props.runtime} sample={false} />}
    </>}
    {flow.notice && <p role="status">{t(flow.notice)}</p>}
    {flow.error && <p role="alert">{t(flow.error)}</p>}
  </section>;
}

function OAuthClientForm(props: { card: CredentialCard; busy: boolean; saveClient: ReturnType<typeof usePluginOAuth>['saveClient'] }) {
  const t = useT();
  const form = useOAuthClientForm(props);
  return <form onSubmit={form.submit} data-private="true" data-agent-private="true">
    <p className="om-keys-status"><KeyStatus saved={false} /> <CardHelp card={props.card} /></p>
    <fieldset disabled={props.busy}>
      {form.fields.map(renderField.bind(null, {}))}
      <button type="submit" className="primary-button">{t('Save')}</button>
    </fieldset>
  </form>;
}
