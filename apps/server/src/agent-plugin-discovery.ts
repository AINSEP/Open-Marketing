import type { AddonSummary, CallContext, Outcome } from '@open-marketing/contracts';
import { readAddonCatalog } from './addon-tools.js';
import type { Addons, AgentPluginState } from './addons.js';

type PluginLookup = { context: CallContext; pluginId: string };
export type AgentPluginDiscovery = {
    catalog: Promise<Outcome<AddonSummary[]>>;
    state(required: { pluginId: string }): Promise<AgentPluginState | null>;
};
export type DiscoverAgentPlugins = (required: { context: CallContext }, options?: { metadataOnly?: boolean }) => AgentPluginDiscovery;
export type AgentPluginReaders = {
    addons: Pick<Addons, 'list'>;
    agentPluginState(required: PluginLookup): Promise<AgentPluginState | null>;
    discoverAgentPlugins?: DiscoverAgentPlugins;
};

/** Open a fresh discovery scope. Adapters without a native inventory can use the paged port. */
export function discoverAgentPlugins(required: { context: CallContext; readers?: AgentPluginReaders }, options?: { metadataOnly?: boolean }): AgentPluginDiscovery {
    const { context, readers } = required;
    return readers?.discoverAgentPlugins?.({ context }, options) ?? memoizePluginStates({
        catalog: readers ? readAddonCatalog({ context, addons: readers.addons, kind: 'agent-plugin' }) : Promise.resolve({ ok: true, value: [] }),
        state: async ({ pluginId }) => readers?.agentPluginState({ context, pluginId }) ?? null,
    });
}

/** Share both in-flight and settled package reads inside one discovery scope. */
export function memoizePluginStates(required: AgentPluginDiscovery): AgentPluginDiscovery {
    const states = new Map<string, Promise<AgentPluginState | null>>();
    return {
        catalog: required.catalog,
        state({ pluginId }) {
            const value = states.get(pluginId) ?? required.state({ pluginId });
            states.set(pluginId, value);
            return value;
        },
    };
}

/** Read enabled entries in catalog order, limiting concurrent filesystem and database work. */
export async function mapEnabledAgentPlugins<T>(required: { discovery: AgentPluginDiscovery; read(input: { pluginId: string; addon: AddonSummary }): Promise<T> }): Promise<Outcome<T[]>> {
    const catalog = await required.discovery.catalog;
    if (!catalog.ok) return catalog;
    const enabled = catalog.value.filter(row => row.kind === 'agent-plugin' && row.enabled);
    const values: T[] = [];
    for (let offset = 0; offset < enabled.length; offset += 16) {
        values.push(...await Promise.all(enabled.slice(offset, offset + 16).map(addon => required.read({ pluginId: addon.id, addon }))));
    }
    return { ok: true, value: values };
}
