import { META_TOOLS, scriptedCall } from '@jini-ai/mcp';
export const playbook = 'addon_agent_plugin_79bbca7f9af11edc93336d6111d038a4';
export const playbookInput = { skill: 'om-playbook' };

export function tool({ name, input, after, resultIncludes, readOnly }) {
  const call = scriptedCall(name, input);
  return { calls: [readOnly ? { ...call, name: META_TOOLS.executeReadonly } : call], after, resultIncludes };
}

export function guidance() {
  return [
    { calls: [{ name: 'search_tools', input: { query: 'om-playbook', limit: 15 } }] },
    tool({ name: '{{result.search_tools.0.id}}', readOnly: true, input: playbookInput, after: 'search_tools' }),
  ];
}

export function completed({ name, input, output }) {
  return { name, ...(input ? { input } : {}), result: { status: 'completed', ...(output ? { output } : {}) } };
}
