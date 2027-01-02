import type { z } from 'zod';
import { apiKeyField, apiKeyValue, pluginDisplayName, connectionPlaintext } from '../../entities/integrations/index.js';
import { withRefreshHint } from '../../shared/api/write-error.js';
export { pluginDisplayName };
import { connectIntegrationTokenSchema, pluginSecretSaveSchema } from '@open-marketing/contracts';
import type { AddonSummary, AppError, CredentialCard, IntegrationSummary, Outcome, TokenPasteResult, credentialPluginStatusSchema } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { findPluginLogo } from '../../shared/ui/plugin-logo.rules.js';
import type { PluginLogoAsset } from '../../shared/ui/plugin-logo.rules.js';

export type KeysApi = NonNullable<StudioApiPort['addons']>;
export type PluginStatus = z.infer<typeof credentialPluginStatusSchema>;
export type KeyCard = { card: CredentialCard; saved: boolean | null; connections: IntegrationSummary[] };
export type KeysRow = { plugin: AddonSummary; status: PluginStatus; cards: KeyCard[]; logo?: PluginLogoAsset };
export type KeysRowFailure = { plugin: AddonSummary; code: AppError['code'] };
export type KeysRowResult = { ok: true; row: KeysRow | null } | { ok: false; code: AppError['code'] };

export async function readPages<T>(required: { read(cursor: { cursor?: string }): Promise<Outcome<{ items: T[]; cursor: string | null }>> }): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = await required.read({ cursor });
    if (!result.ok) throw new Error('Catalog unavailable.');
    items.push(...result.value.items);
    if (!result.value.cursor) return items;
    cursor = result.value.cursor;
  }
  throw new Error('Catalog limit reached.');
}

export async function readKeysCatalog(required: { addons: KeysApi; signal: AbortSignal }, options: { onCatalog(required: { plugins: AddonSummary[] }): void; onRow(required: { plugin: AddonSummary; result: KeysRowResult }): void }): Promise<void> {
  const { addons, signal } = required;
  if (signal.aborted) return;
  const plugins = await readPages({ read: query => addons.list({ query: { ...query, kind: 'agent-plugin', limit: 100 }, signal }) });
  const installed = plugins.filter(plugin => plugin.enabled && plugin.hasCredentialCards !== false);
  if (signal.aborted) return;
  // The catalog names are already known; per-plugin status reads may still be in flight.
  options.onCatalog({ plugins: installed });
  for (let offset = 0; offset < installed.length && !signal.aborted; offset += 20) {
    await Promise.all(installed.slice(offset, offset + 20).map(async plugin => {
      const result = await settleKeysRow({ ...required, plugin });
      if (!signal.aborted) options.onRow({ plugin, result });
    }));
  }
}

/** One plugin's row, with a thrown read reported the same way as a refused one. */
export function settleKeysRow(required: { addons: KeysApi; signal: AbortSignal; plugin: AddonSummary }): Promise<KeysRowResult> {
  return readKeysRow(required).catch((): KeysRowResult => ({ ok: false, code: 'unavailable' }));
}

async function readKeysRow(required: { addons: KeysApi; signal: AbortSignal; plugin: AddonSummary }): Promise<KeysRowResult> {
  const { addons, signal, plugin } = required;
  const result = await addons.oauthStatus({ query: { pluginId: plugin.id }, signal });
  if (!result.ok) return { ok: false, code: result.error.code };
  if (!('credentialCards' in result.value) || !result.value.credentialCards.length) return { ok: true, row: null };
  const status = result.value;
  const declared = status.credentialCards.filter(card => card.pluginId === plugin.id);
  const [connections, secretSaved] = await Promise.all([
    readConnections({ ...required, status, pluginId: plugin.id }),
    declared.some(card => card.saveKind === 'plugin-secret') ? readSecretStatus({ addons, pluginId: plugin.id, signal }) : null,
  ]);
  const cards = declared.map(card => {
    const matches = cardConnections({ card, cards: status.credentialCards, connections });
    return { card, saved: credentialSaved({ card, matches, configured: status.configured, secretSaved }), connections: matches };
  });
  const row = cards.length ? { plugin: { ...plugin, name: pluginDisplayName({ plugin, cardTitles: cards.map(({ card }) => card.title) }) }, status, cards, logo: findPluginLogo({ cards: declared, pluginId: plugin.id }) } : null;
  return { ok: true, row };
}

/** One plugin's pasted-key card and whether a key is saved; `null` when it declares none. */
export async function readApiKeyCard(required: { addons: KeysApi; pluginId: string; signal: AbortSignal }): Promise<KeyCard | null> {
  const status = await required.addons.oauthStatus({ query: { pluginId: required.pluginId }, signal: required.signal });
  if (!status.ok || !('credentialCards' in status.value)) throw new Error('Credential status unavailable.');
  const { credentialCards, configured } = status.value;
  const card = credentialCards.find(item => item.pluginId === required.pluginId && item.saveKind === 'api-key');
  if (!card) return null;
  const connections = await readConnections({ ...required, status: status.value });
  const matches = cardConnections({ card, cards: credentialCards, connections });
  return { card, connections: matches, saved: credentialSaved({ card, matches, configured, secretSaved: null }) };
}

/** Reuse the scoped status page; only overflow needs the paginated inventory. */
async function readConnections({ addons, status, pluginId, signal }: { addons: KeysApi; status: PluginStatus; pluginId: string; signal: AbortSignal }): Promise<IntegrationSummary[]> {
  const all = status.connectionsCursor
    ? await readPages({ read: query => addons.integrations({ query: { ...query, limit: 100 }, signal }) }) : status.connections;
  return all.filter(row => row.pluginId === pluginId);
}

export function compareRows(left: KeysRow, right: KeysRow): number {
  const needsKey = (row: KeysRow) => row.cards.some(({ card, saved }) => card.saveKind !== 'oauth' && saved === false);
  return Number(needsKey(right)) - Number(needsKey(left)) || left.plugin.name.localeCompare(right.plugin.name);
}

export function usesCredentialConnection(card: CredentialCard) { return card.saveKind === 'api-key' || card.saveKind === 'app-credentials'; }
function cardConnections(required: { card: CredentialCard; cards: CredentialCard[]; connections: IntegrationSummary[] }): IntegrationSummary[] {
  const targets = required.cards.filter(usesCredentialConnection);
  const matches = (row: IntegrationSummary, card: CredentialCard) => row.connectionId === card.target || row.connectionId.startsWith(card.target + '.');
  if (required.card.saveKind === 'oauth') return required.connections.filter(row => !targets.some(card => matches(row, card)));
  if (targets.length === 1 && !required.cards.some(card => card.saveKind === 'oauth')) return required.connections;
  return required.connections.filter(row => matches(row, required.card));
}

function credentialSaved(required: { card: CredentialCard; matches: IntegrationSummary[]; configured: boolean; secretSaved: boolean | null }): boolean | null {
  if (required.card.saveKind === 'oauth-client') return required.configured;
  if (required.card.saveKind !== 'plugin-secret') return required.matches.some(row => row.status === 'saved');
  return required.secretSaved;
}

async function readSecretStatus(required: { addons: KeysApi; pluginId: string; signal: AbortSignal }): Promise<boolean | null> {
  const result = await required.addons.pluginSecretStatus({ pluginId: required.pluginId, signal: required.signal }).catch(() => { /* An unavailable status is surfaced without inferring whether the key exists. */ return undefined; });
  return result?.ok ? result.value.configured : null;
}

export async function refreshKeyStatus(required: { addons: KeysApi; row: KeyCard; signal: AbortSignal }): Promise<KeyCard> {
  const { addons, row, signal } = required;
  const { card } = row;
  if (card.saveKind === 'plugin-secret') {
    return { ...row, saved: await readSecretStatus({ addons, pluginId: card.pluginId, signal }) };
  }
  const status = await addons.oauthStatus({ query: { pluginId: card.pluginId }, signal });
  if (!status.ok || !('credentialCards' in status.value)) return { ...row, saved: null };
  const { credentialCards, configured } = status.value;
  const connections = await readConnections({ ...required, status: status.value, pluginId: card.pluginId });
  const matches = cardConnections({ card, cards: credentialCards, connections });
  return { card, connections: matches, saved: credentialSaved({ card, matches, configured, secretSaved: null }) };
}

/** Why a key was not saved, in words the person may read. The text they typed is never repeated. */
export type KeySave = { ok: true } | { ok: false; message: string };
const invalidCredentials: KeySave = { ok: false, message: 'Enter valid credentials and whole-number integer fields.' };
const unconfirmed = 'Connection could not be saved. Refresh before another submission.';

function saveRefusal({ message, card, values }: { message: string; card: CredentialCard; values: Record<string, string> }): KeySave {
  const fields = card.saveKind === 'api-key' ? [apiKeyField({ card })] : (card.secretFields ?? []).map(field => field.name);
  const echoed = fields.some(name => {
    const value = values[name];
    return value && (message.includes(value) || message.includes(JSON.stringify(value).slice(1, -1)));
  });
  return { ok: false, message: echoed ? unconfirmed : withRefreshHint({ message }) };
}

/** The connection this card already has, or the card's own. A disconnected one cannot be reused, so it gets a new name.
 * The list is read again first: one saved a moment ago must be replaced, not joined by a second. */
async function connectionFor(required: { addons: KeysApi; runtime: StudioRuntime; row: KeyCard; signal: AbortSignal }): Promise<string> {
  const current = await refreshKeyStatus(required).catch(() => /* The save still goes ahead, because the server refuses a name that is taken. */ required.row);
  const { target } = required.row.card;
  const saved = current.connections.find(row => row.status === 'saved');
  if (saved) return saved.connectionId;
  return current.connections.some(row => row.connectionId === target) ? target + '.' + required.runtime.ids.next({}) : target;
}

/** The paste route finds the plugin from the key itself, so its answer has to name this card. */
function savedBy({ card, result }: { card: CredentialCard; result: TokenPasteResult }): boolean {
  return result.status === 'saved' && result.pluginId === card.pluginId && result.target === card.target;
}

/** The one way this app saves a key or a credential form. Route by the card declaration: a patternless credential
 * needs an explicit plugin target. */
export async function saveKey(required: { api: StudioApiPort; addons: KeysApi; runtime: StudioRuntime; row: KeyCard; values: Record<string, string>; signal: AbortSignal }): Promise<KeySave> {
  const { api, addons, row: { card }, values, signal } = required;
  const { pluginId, tokenPattern } = card;
  const settle = (result: Outcome<unknown>): KeySave => result.ok ? { ok: true } : saveRefusal({ message: result.error.message, card, values });
  if (card.saveKind === 'plugin-secret') {
    const request = pluginSecretSaveSchema.safeParse({ pluginId, values });
    return request.success ? settle(await addons.setPluginSecret({ request: request.data, signal })) : invalidCredentials;
  }
  if (tokenPattern && api.tokenPaste) {
    const result = await api.tokenPaste({ request: { text: apiKeyValue({ card, values }) }, signal });
    return result.ok && !savedBy({ card, result: result.value }) ? { ok: false, message: unconfirmed } : settle(result);
  }
  const plaintext = connectionPlaintext({ card, values });
  if (!plaintext) return invalidCredentials;
  const request = connectIntegrationTokenSchema.safeParse({ pluginId, connectionId: await connectionFor(required), plaintext, replace: true });
  return request.success ? settle(await addons.connect({ request: request.data, signal })) : invalidCredentials;
}
