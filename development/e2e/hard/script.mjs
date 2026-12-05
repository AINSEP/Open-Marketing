export const playbook = 'addon_agent_plugin_79bbca7f9af11edc93336d6111d038a4';
export const playbookInput = { skill: 'om-playbook' };

export function tool({ id, name, input, after, resultIncludes }) {
  return { calls: [{ name: 'execute_tool', input: { name, operationId: id, input } }], after, resultIncludes };
}

export function guidance({ id }) {
  return [
    { calls: [{ name: 'search_tools', input: { query: 'om-playbook', limit: 15 } }] },
    tool({ id: id + '-guidance', name: '{{result.search_tools.0.name}}', input: playbookInput, after: 'search_tools' }),
  ];
}

export function completed({ name, input, output }) {
  return { name, ...(input ? { input } : {}), result: { status: 'completed', ...(output ? { output } : {}) } };
}
