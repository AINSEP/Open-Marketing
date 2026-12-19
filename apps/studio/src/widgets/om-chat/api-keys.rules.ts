import type { z } from 'zod';
import { titleCaseFromPluginId } from '@jini-ai/agent-plugins/connect';
import { connectIntegrationTokenSchema, pluginSecretSaveSchema } from '@open-marketing/contracts';
import type { AddonSummary, AppError, CredentialCard, IntegrationSummary, Outcome, credentialPluginStatusSchema } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { connectionPlaintext } from '../../shared/integrations/credential-form.js';
import { findPluginLogo } from '../../shared/ui/plugin-logo.rules.js';
import type { PluginLogoAsset } from '../../shared/ui/plugin-logo.rules.js';

export type KeysApi = NonNullable<StudioApiPort['addons']>;
export type PluginStatus = z.infer<typeof credentialPluginStatusSchema>;
export type KeyCard = { card: CredentialCard; saved: boolean | null; connections: IntegrationSummary[] };
export type KeysRow = { plugin: AddonSummary; status: PluginStatus; cards: KeyCard[]; logo?: PluginLogoAsset };
export type KeysRowFailure = { plugin: AddonSummary; code: AppError['code'] };
export type KeysRowResult = { ok: true; row: KeysRow | null } | { ok: false; code: AppError['code'] };

async function readPages<T>(required: { read(cursor: { cursor?: string }): Promise<Outcome<{ items: T[]; cursor: string | null }>> }): Promise<T[]> {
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
      const result = await readKeysRow({ ...required, plugin }).catch((): KeysRowResult => ({ ok: false, code: 'unavailable' }));
      if (!signal.aborted) options.onRow({ plugin, result });
    }));
  }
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

/** Prefer the declared catalog name, then the plugin's credential copy; never show the raw manifest id. */
export function pluginDisplayName({ plugin, cardTitles = [] }: { plugin: AddonSummary; cardTitles?: readonly string[] }): string {
  const catalog = plugin.name.trim();
  if (catalog && catalog !== plugin.id) return catalog;
  const title = cardTitles.map(label => label.trim()).find(label => label && label !== plugin.id);
  if (title) return title;
  const formatted = titleCaseFromPluginId({ pluginId: plugin.id.replaceAll('.', '-') });
  return formatted === plugin.id ? 'API keys' : formatted;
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
  const result = await required.addons.pluginSecretStatus({ pluginId: required.pluginId, signal: required.signal }).catch(() => undefined);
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

/** Route by the card declaration. A patternless credential needs an explicit plugin target. */
export async function saveKey(required: { api: StudioApiPort; addons: KeysApi; runtime: StudioRuntime; row: KeyCard; values: Record<string, string>; signal: AbortSignal }): Promise<boolean> {
  const { api, addons, row: { card, connections }, values, signal } = required;
  const { pluginId, target, tokenPattern } = card;
  if (card.saveKind === 'plugin-secret') {
    const request = pluginSecretSaveSchema.safeParse({ pluginId, values });
    return request.success && (await addons.setPluginSecret({ request: request.data, signal })).ok;
  }
  if (tokenPattern) {
    const result = await api.tokenPaste?.({ request: { text: values.token }, signal });
    return !!result?.ok && result.value.status === 'saved' && result.value.pluginId === pluginId && result.value.target === target;
  }
  const saved = connections.find(row => row.status === 'saved');
  const connectionId = saved?.connectionId ?? (connections.some(row => row.connectionId === target) ? target + '.' + required.runtime.ids.next({}) : target);
  const request = connectIntegrationTokenSchema.safeParse({ pluginId, connectionId, plaintext: connectionPlaintext({ card, values }), replace: true });
  return request.success && (await addons.connect({ request: request.data, signal })).ok;
}

