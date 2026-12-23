import { useT } from '@jini-ai/ui';
import { skillGroups, type usePluginSkills } from '../model/plugin-skills.hooks.js';

type SkillRows = ReturnType<typeof skillGroups>['builtIn'];

/** Read-only: plugin skills are switched with their plugin. */
export function PluginSkills({ error, plugins }: Pick<ReturnType<typeof usePluginSkills>, 'error' | 'plugins'>) {
  const t = useT();
  const groups = skillGroups({ plugins });
  return <>
    {error && <p role="alert" className="error-notice">{t(error)}</p>}
    <SkillGroup title={t('Built in')} rows={groups.builtIn} />
    <SkillGroup title={t('From agent plugins')} rows={groups.added} />
  </>;
}

function SkillGroup({ title, rows }: { title: string; rows: SkillRows }) {
  if (!rows.length) return null;
  return <section className="settings-card" aria-label={title}>
    <h2>{title}</h2>
    <ul>{rows.map(renderSkill)}</ul>
  </section>;
}

function renderSkill(row: SkillRows[number]) {
  return <li key={row.key}>{row.skill} <span className="muted">{row.plugin}</span></li>;
}
