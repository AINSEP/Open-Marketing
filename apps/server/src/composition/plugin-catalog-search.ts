import { collectDeclaredToolKeywords, mergeKeywordMaps, type ToolDescriptor } from '@jini-ai/registry/tool-catalog-builder';
import type { AddonDiscovery } from '@open-marketing/plugins';

export type PluginSearchMetadata = {
    readonly pluginId?: string;
    readonly pluginDiscovery?: AddonDiscovery;
    readonly pluginCapability?: string;
};
type Descriptor = ToolDescriptor & PluginSearchMetadata;

/** Only active guidance sources in this caller snapshot can supply declarations. The manifest
 * cannot introduce a command or add vocabulary to a command owned by another package. */
export function withPluginSearch({ descriptors }: { descriptors: readonly Descriptor[] }): ToolDescriptor[] {
    const byId = new Map(descriptors.map(descriptor => [descriptor.id, descriptor]));
    const sources = new Map(descriptors.flatMap(({ pluginId, pluginDiscovery }) =>
        pluginId && pluginDiscovery ? [[pluginId, pluginDiscovery] as const] : []));
    const declared = collectDeclaredToolKeywords({
        listSources: () => [...sources.keys()].map(packageRoot => ({ packageRoot })),
        readDeclaration: ({ source }) => registeredKeywords({
            pluginId: source.packageRoot, discovery: sources.get(source.packageRoot), byId,
        }),
        isKnownTool: ({ id }) => byId.has(id),
    });
    return descriptors.map(descriptor => enrichPluginDescriptor({
        descriptor, words: declared[descriptor.id], discovery: sources.get(descriptor.pluginId ?? ''),
    }));
}

function registeredKeywords({ pluginId, discovery, byId }: {
    pluginId: string; discovery?: AddonDiscovery; byId: ReadonlyMap<string, Descriptor>;
}) {
    // Native OM projections qualify a plugin's local contribution ID. Federated tools may
    // declare their already-qualified catalog ID.
    const prefix = 'vendor_' + pluginId.replaceAll('-', '_') + '_';
    return Object.fromEntries(Object.entries(discovery?.toolKeywords ?? {}).flatMap(([name, words]) => {
        const exact = byId.get(name);
        const tool = exact?.pluginId === pluginId ? exact : byId.get(prefix + name.replaceAll('.', '_'));
        return tool?.pluginId === pluginId ? [[tool.id, words]] : [];
    }));
}

function enrichPluginDescriptor({ descriptor, words, discovery }: { descriptor: Descriptor; words?: string; discovery?: AddonDiscovery }): ToolDescriptor {
    const { id, metadata, pluginCapability, pluginDiscovery, description = '' } = descriptor;
    const pluginWords = pluginDiscovery?.keywords?.join(' ');
    const capabilities = [...new Set([...(discovery?.capabilities ?? []), ...(pluginCapability ? [pluginCapability] : [])])];
    const details = [words ?? pluginWords, capabilities.join(', ')].filter(Boolean).join(' | ');
    if (!details) return descriptor;
    const keywords = mergeKeywordMaps({ maps: [{ [id]: metadata?.search?.keywords }, { [id]: words ?? pluginWords }] })[id];
    const suffix = '\nPlugin discovery: ' + details;
    return { ...descriptor, description: description + suffix.slice(0, Math.max(0, 4096 - description.length)),
        metadata: { ...metadata, search: { ...metadata?.search, keywords } } };
}
