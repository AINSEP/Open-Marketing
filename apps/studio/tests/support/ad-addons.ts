import type { StudioApiPort } from '../../src/shared/api/index.js';

/** Installed ad plugins and their saved connections, as the pages that choose one by name read them. */
export function adAddons({ addons, connections }: {
  addons: NonNullable<StudioApiPort['addons']>; connections: { pluginId: string; name: string; connectionId: string }[];
}): NonNullable<StudioApiPort['addons']> {
  const plugins = new Map(connections.map(row => [row.pluginId, { id: row.pluginId, kind: 'agent-plugin' as const, name: row.name,
    description: '', version: '1.0.0', enabled: true, revision: 'r1', accountKinds: ['ad' as const] }]));
  return { ...addons,
    list: async () => ({ ok: true, value: { items: [...plugins.values()], cursor: null } }),
    integrations: async () => ({ ok: true, value: { cursor: null,
      items: connections.map(row => ({ pluginId: row.pluginId, connectionId: row.connectionId, status: 'saved' as const })) } }) };
}
