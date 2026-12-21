import { humanizeSkillCategory } from '@jini-ai/ui';
import type { AddonKind, AddonSummary } from '@open-marketing/contracts';

type AddonIdentity = { id: string; name?: string; kind?: AddonKind };
export type ResolveAddonName = (input: AddonIdentity) => string;

/** Choose the installed catalog label before falling back to the event label or a formatted ID. */
export function displayName({ id, name, kind, catalog }: AddonIdentity & {
  catalog?: readonly Pick<AddonSummary, 'id' | 'name' | 'kind'>[];
}): string {
  const current = catalog?.find(addon => addon.id === id && (!kind || addon.kind === kind))?.name.trim();
  if (current && current !== id) return current;
  const reported = name?.trim();
  return reported && reported !== id ? reported : humanizeSkillCategory(id.replace(/[_-]+/g, '-'));
}
