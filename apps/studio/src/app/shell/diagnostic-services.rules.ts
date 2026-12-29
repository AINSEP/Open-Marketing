import { isProviderSettingRequired } from '@jini-ai/plugins/host';
import type { ProviderSettingFieldViewProps, ProviderSettingsCard } from '@jini-ai/plugins/react/PluginProviderSettingsDialog';
import type { AddonSummary, CredentialCard } from '@open-marketing/contracts';
import { pluginDisplayName } from '../../entities/integrations/index.js';
import { readPages, settleKeysRow, usesCredentialConnection, type KeyCard, type KeysApi, type KeysRow } from '../../widgets/om-chat/index.js';

/** What an add-on says it provides when Settings lists it as a diagnostic service. */
const diagnosticKinds = ['observability', 'ai-tracing', 'product-analytics'];

export type DiagnosticService = { id: string; name: string; plugin: AddonSummary; row: KeyCard; saved: boolean };

function service({ row }: { row: KeysRow }): DiagnosticService | undefined {
  const card = row.cards.find(item => usesCredentialConnection(item.card));
  return card && { id: row.plugin.id, name: pluginDisplayName({ plugin: row.plugin }), plugin: row.plugin, row: card, saved: card.saved === true };
}

/** Only the diagnostic add-ons have their key status read. */
export async function readDiagnosticServices({ addons, signal }: { addons: KeysApi; signal: AbortSignal }): Promise<DiagnosticService[]> {
  const plugins = await readPages({ read: query => addons.list({ query: { ...query, kind: 'agent-plugin', limit: 100 }, signal }) });
  const offered = plugins.filter(plugin => plugin.enabled && plugin.provides?.some(kind => diagnosticKinds.includes(kind)));
  const rows = await Promise.all(offered.map(plugin => settleKeysRow({ addons, signal, plugin })));
  return rows.map(result => {
    if (!result.ok) throw new Error('Status unavailable.');
    return result.row ? service({ row: result.row }) : undefined;
  }).filter(item => item !== undefined).sort((left, right) => left.name.localeCompare(right.name));
}

/** A saved key is never read back, so every field starts empty and a save replaces them all. */
export function settingsCard({ card }: { card: CredentialCard }): ProviderSettingsCard {
  const fields = [
    ...(card.fields ?? []).map(field => ({ ...field, secret: false })),
    ...(card.secretFields ?? []).map(field => ({ ...field, secret: true, options: undefined, default: undefined })),
  ].map(({ name, label, hint, required = false, secret, options, default: fallback, requiredWhen, requiredUnless }) =>
    ({ name, label, hint, required, secret, saved: false, options, default: fallback, requiredWhen, requiredUnless }));
  return { pluginId: card.pluginId, store: 'site', appliesAt: 'now', usedByThisSite: true, usedBy: [], fields };
}

export function filledValues({ values }: { values: Readonly<Record<string, string>> }): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value.trim()]).filter(([, value]) => value !== ''));
}

export const settingRequired: typeof isProviderSettingRequired = isProviderSettingRequired;

/** The input's change event, handed to the dialog's value setter. */
export const fieldChange = ({ onChange }: Pick<ProviderSettingFieldViewProps, 'onChange'>) => ({ target }: { target: { value: string } }) => onChange(target.value);
