/** Secure owner form state. Tokens never enter snapshots, messages, or local storage. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import { withRefreshHint } from '../../../shared/api/write-error.js';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import { setConversionSettingsSchema, conversionSettingsStatusSchema, connectIntegrationTokenSchema, pluginSecretSaveSchema, pluginSecretStatusSchema,
  mailProviderSelectionSchema, integrationSummarySchema } from '@open-marketing/contracts';
import { usePluginOAuth } from '../../../shared/api/plugin-oauth.hooks.js';
import { cardFields, connectionPlaintext, readCardForm, resetCredentialForm, submitOAuthClient } from '../../../entities/integrations/index.js';
import type { ConversionSettingsDeclaration, ConversionSettingsStatus, ConversionSettingsValues, AddonSummary, CredentialCard, IntegrationSummary, MailProviderSettings, Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { addonName } from './presentation.rules.js';
import { findPluginLogo } from '../../../shared/ui/plugin-logo.rules.js';
import { copyToClipboard, useT } from '@jini-ai/ui';
import { readMessageConnections } from './message-composer.hooks.js';
import type { MessageConnection } from './message-composer.hooks.js';

export interface IntegrationsPageProps { api: StudioApiPort; runtime: StudioRuntime; onOpenChat?: () => void; online?: boolean; reconnectVersion?: number }
/** Owner mail selection; server acknowledgements alone update saved state. No write retries.
 * @example useMailProvider({ api, runtime });
 * @complexity O(c) render time/space for c <=1000 candidates; one bounded request per action.
 */
export function useMailProvider(required: IntegrationsPageProps) {
  const operation = useAddonOperation(required);
  const t = useT();
  const { api, runtime } = required;
  const source = useMemo(() => ({ api, runtime }), [api, runtime]);
  const [loaded, setLoaded] = useState<{ source: typeof source; settings: MailProviderSettings | null }>();
  const current = loaded?.source === source;
  const settings = current ? loaded.settings : null;
  const [selected, setSelected] = useState('');
  const [alertFrom, setAlertFrom] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const loadFailed = current && !settings;
  const lock = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const failure = 'Mail provider could not be confirmed. Refresh before resubmitting.';
  const canSave = !!settings && (!selected || settings.candidates.some(row => row.pluginId === selected && row.status === 'connected'));
  /** A failed refresh invalidates settings so saving requires a successful read. */
  const load = async (): Promise<boolean> => {
    const signal = controller.current?.signal;
    let result: Outcome<MailProviderSettings> | undefined;
    try {
      result = await required.api.addons?.mailProviderSettings({ signal });
    } catch {
      // Both a synchronous adapter error and a rejected read expose the retry action.
      result = undefined;
    }
    if (signal?.aborted) return false;
    setLoaded({ source, settings: result?.ok ? result.value : null });
    if (!result?.ok) return false;
    setSelected(result.value.selected ?? ''); setAlertFrom(result.value.alertFrom ?? '');
    return true;
  };
  /** POST both settings once, then apply the ack or restore the last confirmed values. */
  const saveSelection = async (): Promise<void> => {
    if (!settings || !canSave) return;
    const signal = controller.current?.signal;
    const result = await operation.run({ name: 'om_mail_provider_set', input: { selected: selected || null, alertFrom: alertFrom.trim() || null }, schema: mailProviderSelectionSchema });
    if (signal?.aborted) return;
    if (!result?.ok) { setSelected(settings.selected ?? ''); setAlertFrom(settings.alertFrom ?? ''); setStatus(failure); return; }
    if (await load()) setStatus('Mail provider saved.');
  };
  /** Serialize actions and suppress late replies after teardown using the existing runtime abort seam. */
  const perform = async (input: { work: () => Promise<unknown> }): Promise<void> => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setStatus('');
    const signal = controller.current?.signal;
    try { await input.work(); }
    catch { if (!signal?.aborted) { setSelected(settings?.selected ?? ''); setAlertFrom(settings?.alertFrom ?? ''); setStatus(failure); } }
    finally { if (!signal?.aborted) { lock.current = false; setBusy(false); } }
  };
  useEffect(() => { const active = required.runtime.abort(); controller.current = active; lock.current = false; void perform({ work: load }); return () => active.abort(); }, [required.api, required.runtime]);
  const previousOnline = useRef(required.online);
  useEffect(() => {
    if (required.online && (busy || lock.current)) return;
    const recovered = previousOnline.current === false && required.online;
    previousOnline.current = required.online;
    if (recovered && loadFailed) void perform({ work: load });
  }, [required.online, busy, loadFailed]);
  /** Native select ABI; values remain local until an explicit save. */
  const change = ({ value }: { value: string }): void => { setSelected(value); };
  /** Native email ABI; the shared API schema validates before any request. */
  const changeFrom = ({ value }: { value: string }): void => { setAlertFrom(value); };
  /** Clearing is a draft edit; Save persists null to restore the plugin default. */
  const resetFrom = (): void => { setAlertFrom(''); };
  const save = (): void => { void perform({ work: saveSelection }); };
  const refresh = (): void => { void perform({ work: load }); };
  return { operation, settings, loadFailed, selected: settings ? selected : '', alertFrom: settings ? alertFrom : '',
    status: current ? t(status) : '', busy: !current || busy, canSave, change, changeFrom, resetFrom, save, refresh,
    hasSavedSettings: !!(settings?.selected || settings?.alertFrom),
    options: mailOptions({ settings, t }) };
}
function mailOptions({ settings, t }: { settings: MailProviderSettings | null; t: ReturnType<typeof useT> }) {
  if (!settings) return [];
  const options = settings.candidates.map(row => ({ value: row.pluginId, disabled: row.status !== 'connected',
    label: t('{name} ({status})', { name: row.label, status: t(row.status === 'connected' ? 'Connected' : 'Unavailable') }) }));
  if (settings.selected && !options.some(option => option.value === settings.selected))
    options.unshift({ value: settings.selected, disabled: true, label: t('{name} ({status})', { name: settings.selected, status: t('Unavailable') }) });
  return options;
}
/** A failed connections read keeps an explicit error beside the empty list. */
function messagingView(required: { outcome: Outcome<MessageConnection[]> }): { items: MessageConnection[]; error: string | null } {
  const { outcome } = required;
  return outcome.ok ? { items: outcome.value, error: null } : { items: [], error: outcome.error.message };
}
export interface ConnectionRowProps { connection: IntegrationSummary; label: string; busy: boolean; webhooks: readonly MessageConnection[]; disconnect(required: { connectionId: string }): Promise<void> }
function connectionRequest({ pluginId, card, form, ids }: { pluginId: string; card: CredentialCard; form: ReturnType<typeof readCardForm>; ids: StudioRuntime['ids'] }) {
  if (!form.valid) return undefined;
  const plaintext = connectionPlaintext({ card, values: form.values });
  return connectIntegrationTokenSchema.safeParse({ pluginId, connectionId: form.connectionId || ids.next({}), plaintext }).data;
}

function connectionSaveError({ message, card, values }: { message: string; card: CredentialCard; values: Record<string, string> }): string {
  const fields = card.saveKind === 'api-key' ? ['token'] : (card.secretFields ?? []).map(field => field.name);
  const echoed = fields.some(name => {
    const value = values[name];
    return value && (message.includes(value) || message.includes(JSON.stringify(value).slice(1, -1)));
  });
  return echoed ? 'Connection could not be saved. Refresh before another submission.' : withRefreshHint({ message });
}

/** Private forms and connection management. Read one installed-plugin page (<=100), including disabled rows.
 * Each plugin reads its own cards; HTTP deadlines bound this accepted N+1 discovery. @example useIntegrations({ api, runtime }); */
export function useIntegrations(required: IntegrationsPageProps) {
  const operation = useAddonOperation(required);
  const [items, setItems] = useState<IntegrationSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const t = useT();
  const [plugins, setPlugins] = useState<Pick<AddonSummary, 'id' | 'name'>[]>([]);
  const [conversionPlugins, setConversionPlugins] = useState<readonly string[]>([]);
  const [messaging, setMessaging] = useState<MessageConnection[]>([]);
  const [messagingError, setMessagingError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const mounted = useRef(false);
  const readEpoch = useRef(0);
  const lastConnection = useRef(required.online);
  const load = async (input: { cursor?: string; signal?: AbortSignal } = {}): Promise<void> => {
    const epoch = ++readEpoch.current;
    const currentEpoch = (): boolean => mounted.current && epoch === readEpoch.current;
    const current = (): boolean => currentEpoch() && !input.signal?.aborted;
    setLoading(true);
    try {
      const addons = required.api.addons;
      if (!addons) { setPlugins([]); setReadError('Integrations are unavailable on this server.'); return; }
      const [result, installed, messageConnections] = await Promise.all([
        addons.integrations({ query: { limit: 100, cursor: input.cursor }, signal: input.signal }),
        addons.list({ query: { kind: 'agent-plugin', limit: 100 }, signal: input.signal }).then(installed => {
          if (installed.ok && current()) {
            setPlugins(installed.value.items.map(row => ({ id: row.id, name: addonName(row) })).sort((a, b) => a.name.localeCompare(b.name)));
          }
          return installed;
        }),
        readMessageConnections({ api: required.api, runtime: required.runtime, signal: input.signal }),
      ]);
      if (!current()) return;
      const view = messagingView({ outcome: messageConnections });
      setMessaging(view.items); setMessagingError(view.error);
      if (!installed.ok) { setPlugins([]); setReadError(installed.error.message); return; }
      if (!result.ok) { setReadError(result.error.message); return; }
      setReadError('');
      setItems(result.value.items); setCursor(result.value.cursor);
      const connected = installed.value.items.filter(plugin => result.value.items.some(row => row.pluginId === plugin.id && row.status === 'saved'));
      const conversions = await Promise.all(connected.map(async plugin => {
        const settings = await addons.conversionSettings({ pluginId: plugin.id, signal: input.signal }).catch(unavailableConversion);
        return settings?.ok && settings.value.declaration ? plugin.id : null;
      }));
      if (current()) setConversionPlugins(conversions.filter((id): id is string => id !== null));
    } catch { if (current()) { setPlugins([]); setReadError('Integrations could not be loaded.'); } }
    finally { if (currentEpoch()) setLoading(false); }
  };
  useEffect(() => {
    mounted.current = true;
    const controller = required.runtime.abort();
    void load({ signal: controller.signal });
    return () => { mounted.current = false; readEpoch.current++; controller.abort(); };
  }, [required.api, required.runtime, required.reconnectVersion]);

  useEffect(() => {
    // Keep the reconnect pending until any read or mutation in flight has settled.
    if (required.online === true && (loading || busy || lock.current)) return;
    const recovered = lastConnection.current === false && required.online === true;
    lastConnection.current = required.online;
    if (!recovered || (!readError && !messagingError)) return;
    // As with manual refresh, the read epoch guards against unmount and superseding loads.
    void load();
  }, [required.online, loading, busy, readError, messagingError]);
  const submitFor = (input: { pluginId: string; card: CredentialCard }) => async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    const form = readCardForm({ event, card: input.card });
    if (lock.current) return;
    const request = connectionRequest({ ...input, form, ids: required.runtime.ids });
    setError(''); setNotice('');
    if (!request) { setError('Enter valid credentials and whole-number integer fields.'); return; }
    if (!required.api.addons) { setError('Integrations are unavailable on this server.'); return; }
    lock.current = true; setBusy(true);
    try {
      const result = await required.api.addons.connect({ request });
      if (!mounted.current) return;
      if (!result.ok) { setError(connectionSaveError({ message: result.error.message, card: input.card, values: form.values })); return; }
      setNotice('Credentials saved on the server. Vendor access is unverified.'); await load();
    } catch { if (mounted.current) setError('Response unavailable. Refresh before another submission.'); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  };
  const disconnect = async (input: { connectionId: string }): Promise<void> => {
    if (lock.current || !required.api.addons) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const result = await operation.run({ name: 'integrations_disconnect', input, schema: integrationSummarySchema });
      if (!mounted.current) return;
      if (!result.ok) { setError('Disconnect response unavailable. Refresh before another submission.'); return; }
      setNotice('Disconnected.'); await load();
    } catch { if (mounted.current) setError('Response unavailable. Refresh before another submission.'); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  };
  const refresh = (): void => { setError(''); void load(); };
  const next = (): void => { if (cursor) void load({ cursor }); };
  const pluginRows = plugins.map(plugin => ({ ...required, pluginId: plugin.id, label: plugin.name, connections: items, submitFor, busy: busy || loading }));
  return { operation, conversionPlugins, conversionRows: pluginRows.filter(row => conversionPlugins.includes(row.pluginId)), pluginRows, items, busy: busy || loading, updating: busy, loading, error: t(error || readError), notice: t(notice), refresh, next, cursor, messaging,
    messagingError: messagingError === null ? '' : t('Messaging connections could not be loaded: {reason}', { reason: t(messagingError) }),
    rows: items.map(connection => ({ connection, label: plugins.find(plugin => plugin.id === connection.pluginId)?.name ?? connection.pluginId, busy: busy || loading, disconnect,
      webhooks: messaging.filter(row => row.connectionId === connection.connectionId) })) };
}
/** Connection row binding and labels are presentation-only; saved does not claim verification. */
export function useConnectionRow(required: ConnectionRowProps) {
  const t = useT();
  const labels = { saved: 'Saved', reconnect_required: 'Reconnect required', disconnected: 'Disconnected' };
  const [copied, setCopied] = useState('');
  /** Server-computed URL only; the owner pastes it into the vendor console. */
  const copy = async (input: { text: string }): Promise<void> => { setCopied(await copyToClipboard(input) ? 'Webhook URL copied.' : 'Copy failed. Select the URL manually.'); };
  return { label: required.label, status: t(labels[required.connection.status]), copied: t(copied),
    webhooks: required.webhooks.map(row => ({ key: row.pluginId + '/' + row.accountId, url: row.inboundWebhookUrl,
      copy: () => { if (row.inboundWebhookUrl) void copy({ text: row.inboundWebhookUrl }); } })),
    disconnect: () => { void required.disconnect({ connectionId: required.connection.connectionId }); } };
}
export interface OAuthVendorProps extends IntegrationsPageProps {
  pluginId: string; label: string; connections: readonly IntegrationSummary[];
  hasCredentialCards?: boolean; openSetup?: boolean;
  submitFor: ReturnType<typeof useIntegrations>['pluginRows'][number]['submitFor']; busy: boolean;
}

/** Cards, private client configuration and the existing cancellable, policy-owned sign-in lifecycle.
 * O(cards × fields + connections), <=32 cards/16 fields/100 connections; 15s HTTP deadlines, no retries. */
export function useOAuthVendor(required: OAuthVendorProps) {
  const t = useT();
  const flow = usePluginOAuth({ ...required, deferStatus: required.hasCredentialCards !== undefined });
  const clearClient = (event: MouseEvent<HTMLButtonElement>): void => {
    resetCredentialForm({ form: event.currentTarget.form });
    flow.clearClient();
  };
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!required.openSetup || !required.hasCredentialCards) return;
    setExpanded(true); flow.refresh();
  }, [required.openSetup, required.hasCredentialCards]);
  const connect = (): void => {
    if (!expanded && required.hasCredentialCards !== undefined) flow.refresh();
    setExpanded(!expanded);
  };
  return { busy: flow.busy, expanded, connect, offersConnection: (required.hasCredentialCards ?? flow.cards.length > 0) || flow.error !== '' || required.connections.some(row => row.pluginId === required.pluginId), hasSavedConnection: required.connections.some(row => row.pluginId === required.pluginId && row.status === 'saved'), notice: t(flow.notice), error: t(flow.error), connectionStatus: t(vendorStatus({ connections: required.connections, pluginId: required.pluginId })),
    logo: findPluginLogo({ cards: flow.cards, pluginId: required.pluginId }),
    cardRows: flow.cards.map(credential => ({ ...required, ...flow, credential, busy: flow.busy || required.busy,
      saveClient: submitOAuthClient({ card: credential, saveClient: flow.saveClient }), clearClient,
      submitConnection: required.submitFor({ pluginId: required.pluginId, card: credential }), fields: cardFields({ card: credential, busy: flow.busy || required.busy }),
    })),
  };
}
export type PluginCardRow = ReturnType<typeof useOAuthVendor>['cardRows'][number];
function vendorStatus(required: { connections: readonly IntegrationSummary[]; pluginId: string }): string {
  const rows = required.connections.filter(row => row.pluginId === required.pluginId);
  if (rows.some(row => row.status === 'reconnect_required')) return 'Reconnect required';
  if (rows.some(row => row.status === 'saved')) return 'Sign-in or token saved';
  return 'No connection saved';
}

/** Plugin-scoped secret form; only boolean status survives a call. O(f), <=16 declared fields, no retries. */
export function usePluginSecret(required: IntegrationsPageProps & { pluginId: string; card: CredentialCard }) {
  const operation = useAddonOperation(required);
  const t = useT();
  const [status, setStatus] = useState('Status unavailable');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const controller = useRef<AbortController | null>(null);
  /** Both operations use the same lock, cancellation and fixed-error boundary; never retain field values. */
  const perform = async (input: { request?: import('@open-marketing/contracts').PluginSecretSave }): Promise<void> => {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    const signal = controller.current?.signal;
    const failure = input.request ? 'Save unconfirmed. Refresh before resubmitting.' : 'Status unavailable';
    try {
      const result = input.request ? await required.api.addons?.setPluginSecret({ request: input.request, signal }) : await required.api.addons?.pluginSecretStatus({ pluginId: required.pluginId, signal });
      if (signal?.aborted) return;
      if (!result?.ok) { setStatus(failure); return; }
      setStatus(result.value.configured ? 'Secret configured' : 'Secret not configured');
    } catch { if (!signal?.aborted) setStatus(failure); }
    finally { if (!signal?.aborted) { lock.current = false; setBusy(false); } }
  };
  useEffect(() => { const active = required.runtime.abort(); controller.current = active; lock.current = false; void perform({}); return () => active.abort(); }, [required.api, required.runtime, required.pluginId]);
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    const { valid, values } = readCardForm({ event, card: required.card });
    const request = pluginSecretSaveSchema.safeParse({ pluginId: required.pluginId, values });
    if (!valid || !request.success || !Object.keys(request.data.values).length) { setStatus('Enter valid secret fields.'); return; }
    void perform({ request: request.data });
  };
  const clear = async (event: MouseEvent<HTMLButtonElement>): Promise<void> => {
    resetCredentialForm({ form: event.currentTarget.form });
    const result = await operation.run({ name: 'integrations_plugin_secret_clear', input: { pluginId: required.pluginId }, schema: pluginSecretStatusSchema });
    if (result.ok) await perform({});
    else if (!controller.current?.signal.aborted) setStatus('Save unconfirmed. Refresh before resubmitting.');
  };
  const refresh = (): void => { void perform({}); };
  return { operation, status: t(status), busy: busy || operation.waiting, submit, clear, refresh, fields: cardFields({ card: required.card, busy: busy || operation.waiting }) };
}
/** Textarea uses one key=value pair per line; identifiers remain strings and duplicate keys fail.
 * Native String operations only; split at the first '=' so values are never silently truncated.
 * @complexity O(text bytes), <=4096 bytes per field from the form; pure, no side effects.
 */
function conversionMap(required: { text: string }): Record<string, string> | null {
  const entries = required.text.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const separator = line.indexOf('=');
    return separator < 1 ? null : [line.slice(0, separator).trim(), line.slice(separator + 1).trim()] as const;
  });
  if (entries.some(entry => entry === null)) return null;
  const pairs = entries.filter(entry => entry !== null);
  if (new Set(pairs.map(([key]) => key)).size !== pairs.length) return null;
  return Object.fromEntries(pairs);
}

/** Interpret only declared form fields. Blank fields omit values; all blank explicitly clears.
 * @complexity O(fields + text bytes), <=8 fields/4096 bytes each; shared schema validates shape.
 */
function conversionFormValues(required: { declaration: ConversionSettingsDeclaration; data: FormData }): ConversionSettingsValues | null {
  const values: ConversionSettingsValues = {};
  for (const field of required.declaration.fields) {
    const text = String(required.data.get(field.name) ?? '').trim();
    if (!text) continue;
    const value = field.kind === 'string' ? text : conversionMap({ text });
    if (value === null) return null;
    values[field.name] = value;
  }
  return values;
}

/** Load/save one installed plugin's non-secret workspace settings. No write retries or verification claims.
 * @example useConversionSettings({ api, runtime, pluginId });
 * @complexity <=8 declared fields and <=4096 stored bytes; one bounded HTTP request per action.
 */
export function useConversionSettings(required: IntegrationsPageProps & { pluginId: string }) {
  const operation = useAddonOperation(required);
  const t = useT();
  const [settings, setSettings] = useState<ConversionSettingsStatus | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const failure = 'Conversion settings could not be confirmed. Refresh before resubmitting.';
  const perform = async (input: { request?: { pluginId: string; values: ConversionSettingsValues } }): Promise<void> => {
    if (lock.current) return;
    const signal = controller.current?.signal;
    lock.current = true; setBusy(true); setStatus('');
    try {
      const result = input.request ? await operation.run({ name: 'integrations_conversion_settings_set', input: input.request, schema: conversionSettingsStatusSchema })
        : await required.api.addons?.conversionSettings({ pluginId: required.pluginId, signal });
      if (signal?.aborted) return;
      if (!result?.ok) { setStatus(failure); return; }
      setSettings(result.value); setStatus(input.request ? 'Saved' : '');
    } catch { if (!signal?.aborted) setStatus(failure); }
    finally { if (!signal?.aborted) { lock.current = false; setBusy(false); } }
  };
  useEffect(() => {
    const active = required.runtime.abort(); controller.current = active; lock.current = false; setSettings(null);
    void perform({});
    return () => active.abort();
  }, [required.api, required.runtime, required.pluginId]);
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!settings?.declaration || lock.current) return;
    const values = conversionFormValues({ declaration: settings.declaration, data: new FormData(event.currentTarget) });
    const request = setConversionSettingsSchema.safeParse({ pluginId: required.pluginId, values });
    if (!request.success) { setStatus('Enter valid settings; mappings use one unique key=value pair per line.'); return; }
    void perform({ request: request.data });
  };
  const refresh = (): void => { void perform({}); };
  const fields = (settings?.declaration?.fields ?? []).map(field => {
    const value = settings?.values?.[field.name];
    const defaultValue = typeof value === 'string' ? value : Object.entries(value ?? {}).map(([key, value]) => key + '=' + value).join('\n');
    return { ...field, id: required.pluginId + '-conversion-' + field.name, defaultValue, busy,
      inputType: 'text', maxLength: field.kind === 'string' ? 128 : 4096, required: false, nonSecret: true };
  });
  return { operation, declaration: settings?.declaration ?? null, fields, status: t(status), busy, submit, refresh };
}

/** An unavailable settings read cannot remove the installed service list. */
function unavailableConversion(): null { return null; }
