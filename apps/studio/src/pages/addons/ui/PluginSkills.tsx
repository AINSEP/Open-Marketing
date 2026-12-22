import { useT } from '@jini-ai/ui';
import { useInstalledAddons, type InstalledAddons } from '../../../shared/api/installed-addons.hooks.js';
import { addonName } from '../model/presentation.rules.js';
import type { PackagePageProps } from '../model/packages.hooks.js';

/** Skills that arrive inside agent plugins. */
export function usePluginSkills({ api, runtime, revision }: Pick<PackagePageProps, 'api' | 'runtime'> & { revision?: number }) {
  const catalog = useInstalledAddons({ api, runtime, addonRevision: revision, enabled: Boolean(api.addons) });
  return { error: catalog.error, plugins: catalog.items.filter(addon => addon.kind === 'agent-plugin' && addon.enabled && addon.skills?.length) };
}

/** Read-only: plugin skills are switched with their plugin. */
export function PluginSkills({ error, plugins }: ReturnType<typeof usePluginSkills>) {
  const t = useT();
  return <>
    {error && <p role="alert" className="error-notice">{t(error)}</p>}
    <SkillGroup title={t('Built in')} plugins={plugins.filter(addon => addon.builtIn)} />
    <SkillGroup title={t('From agent plugins')} plugins={plugins.filter(addon => !addon.builtIn)} />
  </>;
}

function SkillGroup({ title, plugins }: { title: string; plugins: InstalledAddons['items'] }) {
  if (!plugins.length) return null;
  return <section className="settings-card" aria-label={title}>
    <h2>{title}</h2>
    <ul>{plugins.flatMap(renderPluginSkills)}</ul>
  </section>;
}

function renderPluginSkills(addon: InstalledAddons['items'][number]) {
  return (addon.skills ?? []).map(skill => <li key={addon.id + ':' + skill}>{skill} <span className="muted">{addonName(addon)}</span></li>);
}
