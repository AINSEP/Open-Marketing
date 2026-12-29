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
  return <section className="settings-card plugin-skills" data-shell-surface="card" aria-label={title}>
    <h2>{title}</h2>
    <ul>{renderSkillRows({ rows, inspect })}</ul>
  </section>;
}

function renderSkillRows({ rows, inspect }: { rows: SkillRows; inspect: Inspect }) {
  const shown = [];
  for (const row of rows) shown.push(<SkillRow key={row.key} row={row} inspect={inspect} />);
  return shown;
}

function SkillRow({ row, inspect }: { row: SkillRows[number]; inspect: Inspect }) {
  const t = useT();
  const label = t('Inspect skill files — {name}', { name: row.title });
  const open = inspect.bind(null, { addon: row.addon }, { skill: { id: row.skill, title: row.title } });
  return <li><div><strong>{row.title}</strong> <span className="muted">{t('from {name}', { name: row.plugin })}</span>
    {row.description && <p className="muted">{row.description}</p>}</div>
    <button type="button" className="package-icon" aria-label={label} title={label} onClick={open} data-agent-element={'skills-inspect-' + row.key}><RemixIcon name="eye-line" /></button></li>;
}
