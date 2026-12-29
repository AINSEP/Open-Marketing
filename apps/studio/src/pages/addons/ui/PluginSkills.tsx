import { RemixIcon, useT } from '@jini-ai/ui';
import type { usePackageInspection } from '../model/packages.hooks.js';
import { skillGroups, type usePluginSkills } from '../model/plugin-skills.hooks.js';

type SkillRows = ReturnType<typeof skillGroups>['builtIn'];

/** Read-only: plugin skills are switched with their plugin. */
export function PluginSkills({ plugins, inspect }: Pick<ReturnType<typeof usePluginSkills>, 'plugins'> & { inspect: Inspect }) {
  const t = useT();
  const groups = skillGroups({ plugins });
  return <>
    <SkillGroup title={t('Built in')} rows={groups.builtIn} inspect={inspect} />
    <SkillGroup title={t('From agent plugins')} rows={groups.added} inspect={inspect} />
  </>;
}

type Inspect = ReturnType<typeof usePackageInspection>['open'];

function SkillGroup({ title, rows, inspect }: { title: string; rows: SkillRows; inspect: Inspect }) {
  if (!rows.length) return null;
  return <section className="settings-card plugin-skills" aria-label={title}>
    <h2>{title}</h2>
    <ul>{rows.map(row => <SkillRow key={row.key} row={row} inspect={inspect} />)}</ul>
  </section>;
}

function SkillRow({ row, inspect }: { row: SkillRows[number]; inspect: Inspect }) {
  const t = useT();
  const label = t('Inspect skill files — {name}', { name: row.title });
  return <li><div><strong>{row.title}</strong> <span className="muted">{t('from {name}', { name: row.plugin })}</span>
    {row.description && <p className="muted">{row.description}</p>}</div>
    <button type="button" className="package-icon" aria-label={label} title={label} onClick={() => inspect({ addon: row.addon }, { skill: { id: row.skill, title: row.title } })} data-agent-element={'skills-inspect-' + row.key}><RemixIcon name="eye-line" /></button></li>;
}
