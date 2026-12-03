import type { z } from 'zod';
import { connectIntegrationTokenSchema, pluginSecretSaveSchema } from '@open-marketing/contracts';
import type { AddonSummary, CredentialCard, IntegrationSummary, Outcome, credentialPluginStatusSchema } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { connectionPlaintext } from '../../shared/integrations/credential-form.js';

export type KeysApi = NonNullable<StudioApiPort['addons']>;
export type PluginStatus = z.infer<typeof credentialPluginStatusSchema>;
export type KeyCard = { card: CredentialCard; saved: boolean | null; connections: IntegrationSummary[] };
export type KeysRow = { plugin: AddonSummary; status: PluginStatus; cards: KeyCard[] };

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

export async function readKeysCatalog(required: { addons: KeysApi; signal: AbortSignal }): Promise<KeysRow[]> {
  const { addons, signal } = required;
  const [plugins, connections] = await Promise.all([
    readPages({ read: query => addons.list({ query: { ...query, kind: 'agent-plugin', limit: 100 }, signal }) }),
    readPages({ read: query => addons.integrations({ query: { ...query, limit: 100 }, signal }) }),
  ]);
  const installed = plugins.filter(plugin => plugin.enabled);
  const rows: KeysRow[] = [];
  for (let offset = 0; offset < installed.length && !signal.aborted; offset += 20) {
    const batch = await Promise.all(installed.slice(offset, offset + 20).map(plugin => readKeysRow({ ...required, plugin, connections })));
    rows.push(...batch.filter(row => row !== null));
  }
  return rows.sort(compareRows);
}

async function readKeysRow(required: { addons: KeysApi; signal: AbortSignal; plugin: AddonSummary; connections: IntegrationSummary[] }): Promise<KeysRow | null> {
  const { addons, signal, plugin } = required;
  const result = await addons.oauthStatus({ query: { pluginId: plugin.id }, signal });
  if (!result.ok) throw new Error('Credential cards unavailable.');
  if (!('credentialCards' in result.value) || !result.value.credentialCards.length) return null;
  const status = result.value;
  const connections = required.connections.filter(row => row.pluginId === plugin.id);
  const cards = await Promise.all(status.credentialCards.filter(card => card.pluginId === plugin.id).map(async card => {
    const matches = cardConnections({ card, cards: status.credentialCards, connections });
    const saved = await credentialSaved({ addons, card, matches, signal, configured: status.configured });
    return { card, saved, connections: matches };
  }));
  return cards.length ? { plugin, status, cards } : null;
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

async function credentialSaved(required: { addons: KeysApi; card: CredentialCard; matches: IntegrationSummary[]; signal: AbortSignal; configured: boolean }): Promise<boolean | null> {
  if (required.card.saveKind === 'oauth-client') return required.configured;
  if (required.card.saveKind !== 'plugin-secret') return required.matches.some(row => row.status === 'saved');
  const result = await required.addons.pluginSecretStatus({ pluginId: required.card.pluginId, signal: required.signal }).catch(() => undefined);
  return result?.ok ? result.value.configured : null;
}

export async function refreshKeyStatus(required: { addons: KeysApi; row: KeyCard; signal: AbortSignal }): Promise<KeyCard> {
  const { addons, row, signal } = required;
  const { card } = row;
  if (card.saveKind === 'plugin-secret') {
    return { ...row, saved: await credentialSaved({ ...required, card, matches: [], configured: false }) };
  }
  const status = await addons.oauthStatus({ query: { pluginId: card.pluginId }, signal });
  if (!status.ok || !('credentialCards' in status.value)) return { ...row, saved: null };
  const { credentialCards, connections, connectionsCursor, configured } = status.value;
  const all = connectionsCursor ? await readPages({ read: query => addons.integrations({ query: { ...query, limit: 100 }, signal }) }) : connections;
  const matches = cardConnections({ card, cards: credentialCards, connections: all.filter(row => row.pluginId === card.pluginId) });
  return { card, connections: matches, saved: await credentialSaved({ ...required, card, matches, configured }) };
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

export function matchesKeyPattern(required: { pattern?: string; token?: string }): boolean {
  if (!required.pattern) return true;
  return new RegExp('^(?:' + required.pattern + ')$').test(required.token ?? '');
}
