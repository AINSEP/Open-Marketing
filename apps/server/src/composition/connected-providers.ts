/** Providers the owner connected through an add-on. Core names no service: an add-on declares what it
 * provides and which bundled Jini provider plugin runs it, and its saved connection holds the fields. */
import { createPluginProviderHost } from '@jini-ai/plugins/host';
import { z } from 'zod';
import type { CallContext } from '@open-marketing/contracts';
import { discoverAgentPlugins, mapEnabledAgentPlugins, type AgentPluginDiscovery, type AgentPluginReaders } from '../agent-plugin-discovery.js';
import type { Integrations } from '../integrations.js';
import { hasMethods, providerContributions } from './sqlite-trace.js';

export type LoadModule = Parameters<typeof providerContributions>[0]['loadModule'];
export type ProviderSources = { addons: AgentPluginReaders; integrations: Pick<Integrations, 'list' | 'access'> };
/** One connected provider plugin and its saved fields. */
export type ProviderConnection = { providerPlugin: string; values: Readonly<Record<string, string>> };
/** What a refresh reads, or nothing while add-ons are not bound yet. */
export function providerSources({ addons, integrations }: { addons: AgentPluginReaders | undefined; integrations: ProviderSources['integrations'] }): ProviderSources | undefined {
    return addons && { addons, integrations };
}

const manifestSchema = z.looseObject({ version: z.string().min(1), integrity: z.record(z.string(), z.string()),
    contributes: z.looseObject({ providers: z.array(z.looseObject({ contract: z.string(), id: z.string(),
        settings: z.array(z.looseObject({ name: z.string(), default: z.string().optional(),
            options: z.array(z.looseObject({ value: z.string() })).optional() })).default([]) })) }) });
const linkSchema = z.looseObject({ providerPlugin: z.string().regex(/^[a-z0-9-]{1,64}$/), provides: z.array(z.string()) });
const valuesSchema = z.record(z.string(), z.unknown()).transform(values =>
    Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')));

type FindInput = { context: CallContext; sources: ProviderSources; provides: string };

async function savedValues({ context, sources, pluginId }: FindInput & { pluginId: string }): Promise<Record<string, string> | undefined> {
    const listed = await sources.integrations.list({ context, query: { pluginId, limit: 20 } });
    const connection = listed.ok ? listed.value.items.find(item => item.status === 'saved') : undefined;
    if (!connection) return undefined;
    const service = { ...context, principal: { kind: 'service' as const, serviceId: 'om-connected-providers' } };
    const access = await sources.integrations.access({ context: service, pluginId, connectionId: connection.connectionId });
    return access.ok ? valuesSchema.parse(JSON.parse(access.value.accessToken)) : undefined;
}

async function connectionOf(required: FindInput & { discovery: AgentPluginDiscovery; pluginId: string }): Promise<ProviderConnection | undefined> {
    const state = await required.discovery.state({ pluginId: required.pluginId });
    const link = linkSchema.safeParse(state?.metadata);
    if (!link.success || !link.data.provides.includes(required.provides)) return undefined;
    const values = await savedValues(required);
    return values && { providerPlugin: link.data.providerPlugin, values };
}

/** Every switched-on add-on that provides this and has a saved connection. */
export async function findProviderConnections(required: FindInput): Promise<ProviderConnection[]> {
    const discovery = discoverAgentPlugins({ context: required.context, readers: required.sources.addons });
    const found = await mapEnabledAgentPlugins({ discovery, read: ({ pluginId }) => connectionOf({ ...required, discovery, pluginId }) });
    if (!found.ok) throw new Error('Add-on list unavailable');
    return found.value.flatMap(connection => connection ? [connection] : []);
}

export type ProviderKind = { contract: string; methods: readonly string[] };

/** The saved values to mask in anything sent out. A declared choice ("none", "bearer") is not a secret,
 * and masking it would blank that word wherever it appears. */
function privateValues({ settings, values }: { settings: readonly { name: string; options?: readonly unknown[] }[]; values: ProviderConnection['values'] }): string[] {
    const choices = new Set(settings.filter(setting => setting.options).map(setting => setting.name));
    return Object.entries(values).flatMap(([name, value]) => choices.has(name) ? [] : [value]);
}

/** One provider from the bundled Jini provider plugin that the add-on names. `hostSettings` are what the
 * app itself states (such as its name); the manifest's defaults and the saved values override them. */
export async function loadProvider<Port>({ loadModule, connection, kind, warn }: { loadModule: LoadModule; connection: ProviderConnection; kind: ProviderKind; warn: () => void },
    optional: { factoryOptions?: Record<string, unknown>; hostSettings?: Record<string, string> } = {}): Promise<{ port: Port; privateValues: string[]; dispose(): Promise<void> }> {
    const { registry, manifest } = await providerContributions({ loadModule, id: connection.providerPlugin, schema: manifestSchema });
    const provider = manifest.contributes.providers.find(item => item.contract === kind.contract);
    if (!provider) throw new Error(connection.providerPlugin + ': no ' + kind.contract + ' provider');
    const host = createPluginProviderHost({ contributions: registry, contracts: [{ contract: kind.contract,
        validate: ({ provider: port }) => hasMethods({ port, methods: kind.methods }) ? undefined : 'expected a ' + kind.contract + ' port' }] },
    { onError: warn });
    const defaults = Object.fromEntries(provider.settings.flatMap(setting => setting.default === undefined ? [] : [[setting.name, setting.default]]));
    const lease = await host.initialize({ contract: kind.contract, id: provider.id, input: { ...optional.hostSettings, ...defaults, ...connection.values } },
        { factoryOptions: optional.factoryOptions });
    if (!lease) {
        await host.dispose({});
        throw new Error(connection.providerPlugin + ': could not start');
    }
    return { port: lease.port as Port, privateValues: privateValues({ settings: provider.settings, values: connection.values }), async dispose() {
        await lease.dispose({}).catch(warn);
        await host.dispose({});
    } };
}
