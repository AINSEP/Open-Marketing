import { humanizeSkillCategory } from '@jini-ai/ui';

/** Preserve declared display names. Format the stable ID when it is the only label. */
export function addonName(required: { id: string; name: string }): string {
  return required.name === required.id ? humanizeSkillCategory(required.id.replace(/[_-]+/g, '-')) : required.name;
}
