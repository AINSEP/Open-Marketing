import { useInstalledAddons, type InstalledAddons } from '../../../shared/api/installed-addons.hooks.js';
import { addonName } from './presentation.rules.js';
import type { PackagePageProps } from './packages.hooks.js';
import { useRetryRecoveredRead, type AddonReadConnection } from './read-recovery.hooks.js';

/** Skills that arrive inside agent plugins. */
export function usePluginSkills({ api, runtime, reconnectVersion, ...connection }: Pick<PackagePageProps, 'api' | 'runtime' | 'reconnectVersion'> & AddonReadConnection) {
  const catalog = useInstalledAddons({ api, runtime, addonRevision: reconnectVersion, enabled: Boolean(api.addons) });
  useRetryRecoveredRead({ ...connection, busy: catalog.loading, failed: !!catalog.error, retry: catalog.refresh });
  return { refresh: catalog.refresh, loading: catalog.loading, error: catalog.error, plugins: catalog.items.filter(addon => addon.kind === 'agent-plugin' && addon.enabled && addon.skills?.length) };
}

const initials: Record<string, string> = { cro: 'CRO', om: 'OM', seo: 'SEO' };

/** A skill's id as words: "send-email" reads as "Send email". A skill named after its plugin takes the plugin's own spelling. */
function skillTitle({ id, plugin }: { id: string; plugin: string }) {
  if (plugin.toLowerCase().replace(/\s+/g, '-') === id) return plugin;
  const words = id.split(/[-_]+/).map(word => initials[word] ?? word).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** One row per skill, A to Z, with built-in plugins apart from the added ones. */
export function skillGroups({ plugins }: { plugins: InstalledAddons['items'] }) {
  const rows = ({ builtIn }: { builtIn: boolean }) => plugins.filter(addon => Boolean(addon.builtIn) === builtIn)
    .flatMap(addon => (addon.skills ?? []).map(skill => ({ key: addon.id + ':' + skill, title: skillTitle({ id: skill, plugin: addonName(addon) }), skill, addon,
      description: addon.skillDescriptions?.[skill], plugin: addonName(addon) })))
    .sort((left, right) => left.title.localeCompare(right.title));
  return { builtIn: rows({ builtIn: true }), added: rows({ builtIn: false }) };
}
