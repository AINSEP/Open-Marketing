import { META_TOOLS, scriptedCall } from '@jini-ai/mcp';
export const playbook = 'addon_agent_plugin_om_playbook_79bbca7f';
export const playbookInput = { skill: 'om-playbook' };

/** @param {{ name: string, input: Record<string, unknown>, after?: string, resultIncludes?: string[], readOnly?: boolean }} required */
export function tool({ name, input, after, resultIncludes, readOnly }) {
  const call = scriptedCall(name, input);
  return { calls: [readOnly ? { ...call, name: META_TOOLS.executeReadonly } : call], after, resultIncludes };
}

export function guidance() {
  return [
    { calls: [{ name: 'search_tools', input: { query: 'om-playbook', limit: 15 } }] },
    tool({ name: `{{search.${playbook}}}`, readOnly: true, input: playbookInput, after: 'search_tools' }),
  ];
}

export function completed({ name, input, output }) {
  return { name, ...(input ? { input } : {}), result: { status: 'completed', ...(output ? { output } : {}) } };
}
