import { useEffect, useRef } from 'react';
import { useInstalledAddons, type InstalledAddons } from '../../../shared/api/installed-addons.hooks.js';
import { addonName } from './presentation.rules.js';
import type { PackagePageProps } from './packages.hooks.js';

/** Skills that arrive inside agent plugins. */
export function usePluginSkills({ api, runtime, revision, online }: Pick<PackagePageProps, 'api' | 'runtime' | 'online'> & { revision?: number }) {
  const catalog = useInstalledAddons({ api, runtime, addonRevision: revision, enabled: Boolean(api.addons) });
  const previousOnline = useRef(online);
  useEffect(() => {
    if (online && catalog.loading) return;
    const recovered = previousOnline.current === false && online;
    previousOnline.current = online;
    if (recovered && catalog.error) catalog.refresh();
  }, [online, catalog.loading, catalog.error, catalog.refresh]);
  return { refresh: catalog.refresh, loading: catalog.loading, error: catalog.error, plugins: catalog.items.filter(addon => addon.kind === 'agent-plugin' && addon.enabled && addon.skills?.length) };
}

/** A skill's id as words: "send-email" reads as "Send email". */
function skillTitle({ id }: { id: string }) {
  const words = id.replace(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** One row per skill, A to Z, with built-in plugins apart from the added ones. */
export function skillGroups({ plugins }: { plugins: InstalledAddons['items'] }) {
  const rows = ({ builtIn }: { builtIn: boolean }) => plugins.filter(addon => Boolean(addon.builtIn) === builtIn)
    .flatMap(addon => (addon.skills ?? []).map(skill => ({ key: addon.id + ':' + skill, title: skillTitle({ id: skill }),
      description: addon.skillDescriptions?.[skill], plugin: addonName(addon) })))
    .sort((left, right) => left.title.localeCompare(right.title));
  return { builtIn: rows({ builtIn: true }), added: rows({ builtIn: false }) };
}
