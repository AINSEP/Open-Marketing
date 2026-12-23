import { useInstalledAddons, type InstalledAddons } from '../../../shared/api/installed-addons.hooks.js';
import { addonName } from './presentation.rules.js';
import type { PackagePageProps } from './packages.hooks.js';

/** Skills that arrive inside agent plugins. */
export function usePluginSkills({ api, runtime, revision }: Pick<PackagePageProps, 'api' | 'runtime'> & { revision?: number }) {
  const catalog = useInstalledAddons({ api, runtime, addonRevision: revision, enabled: Boolean(api.addons) });
  return { loading: catalog.loading, error: catalog.error, plugins: catalog.items.filter(addon => addon.kind === 'agent-plugin' && addon.enabled && addon.skills?.length) };
}

/** One row per skill, with built-in plugins apart from the added ones. */
export function skillGroups({ plugins }: { plugins: InstalledAddons['items'] }) {
  const rows = ({ builtIn }: { builtIn: boolean }) => plugins.filter(addon => Boolean(addon.builtIn) === builtIn)
    .flatMap(addon => (addon.skills ?? []).map(skill => ({ key: addon.id + ':' + skill, skill, plugin: addonName(addon) })));
  return { builtIn: rows({ builtIn: true }), added: rows({ builtIn: false }) };
}
