import { titleCaseFromPluginId } from '@jini-ai/agent-plugins/connect';
import type { AddonSummary } from '@open-marketing/contracts';

/** Prefer the declared catalog name, then the plugin's credential copy; never show the raw manifest id. */
export function pluginDisplayName({ plugin, cardTitles = [] }: { plugin: AddonSummary; cardTitles?: readonly string[] }): string {
  const catalog = plugin.name.trim();
  if (catalog && catalog !== plugin.id) return catalog;
  const title = cardTitles.map(label => label.trim()).find(label => label && label !== plugin.id);
  if (title) return title;
  const formatted = titleCaseFromPluginId({ pluginId: plugin.id.replaceAll('.', '-') });
  return formatted === plugin.id ? 'API keys' : formatted;
}
