/** Wires usage events: the saved switch and install ID, and whichever product-analytics add-on is
 * connected. Core names no service; an add-on declares what it provides and which provider runs it. */
import { createRequire } from 'node:module';
import type { ProductAnalyticsPort } from '@jini-ai/core/contracts/observability';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { describeTelemetryFailure } from '@jini-ai/diagnostics/observability';
import { createPluginProviderHost } from '@jini-ai/plugins/host';
import { z } from 'zod';
import type { CallContext, IdPort, ProductUsageSettings, SqlSession } from '@open-marketing/contracts';
import { discoverAgentPlugins, mapEnabledAgentPlugins, type AgentPluginDiscovery, type AgentPluginReaders } from '../agent-plugin-discovery.js';
import type { Integrations } from '../integrations.js';
import { createDestinations, type AnalyticsConnection, type AnalyticsDestination } from '../product-usage/destinations.js';
import { readStoredUsage, writeStoredUsage } from '../product-usage/settings.js';
import { createProductUsage, type TrackUsage } from '../product-usage/usage.js';
import { hasMethods, providerContributions } from './sqlite-trace.js';

type LoadModule = Parameters<typeof providerContributions>[0]['loadModule'];
const contract = 'product_analytics';
const manifestSchema = z.looseObject({ version: z.string().min(1), integrity: z.record(z.string(), z.string()),
    contributes: z.looseObject({ providers: z.array(z.looseObject({ contract: z.string(), id: z.string(),
        settings: z.array(z.looseObject({ name: z.string(), default: z.string().optional() })).default([]) })) }) });
const linkSchema = z.looseObject({ providerPlugin: z.string().regex(/^[a-z0-9-]{1,64}$/), provides: z.array(z.string()) });
const valuesSchema = z.record(z.string(), z.unknown()).transform(values =>
    Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')));

export type AnalyticsSources = { addons: AgentPluginReaders; integrations: Pick<Integrations, 'list' | 'access'> };
/** What a refresh reads, or nothing while add-ons are not bound yet. */
export function analyticsSources({ addons, integrations }: { addons: AgentPluginReaders | undefined; integrations: AnalyticsSources['integrations'] }): AnalyticsSources | undefined {
    return addons && { addons, integrations };
}
type FindInput = { context: CallContext; sources: AnalyticsSources };

async function savedValues({ context, sources, pluginId }: FindInput & { pluginId: string }): Promise<Record<string, string> | undefined> {
    const listed = await sources.integrations.list({ context, query: { pluginId, limit: 20 } });
    const connection = listed.ok ? listed.value.items.find(item => item.status === 'saved') : undefined;
    if (!connection) return undefined;
    const service = { ...context, principal: { kind: 'service' as const, serviceId: 'om-product-usage' } };
    const access = await sources.integrations.access({ context: service, pluginId, connectionId: connection.connectionId });
    return access.ok ? valuesSchema.parse(JSON.parse(access.value.accessToken)) : undefined;
}

async function connectionOf(required: FindInput & { discovery: AgentPluginDiscovery; pluginId: string }): Promise<AnalyticsConnection | undefined> {
    const state = await required.discovery.state({ pluginId: required.pluginId });
    const link = linkSchema.safeParse(state?.metadata);
    if (!link.success || !link.data.provides.includes('product-analytics')) return undefined;
    const values = await savedValues(required);
    return values && { providerPlugin: link.data.providerPlugin, values };
}

/** Every switched-on add-on that provides product analytics and has a saved connection. */
export async function findAnalyticsConnections({ context, sources }: FindInput): Promise<AnalyticsConnection[]> {
    const discovery = discoverAgentPlugins({ context, readers: sources.addons });
    const found = await mapEnabledAgentPlugins({ discovery, read: ({ pluginId }) => connectionOf({ context, sources, discovery, pluginId }) });
    if (!found.ok) throw new Error('Add-on list unavailable');
    return found.value.flatMap(connection => connection ? [connection] : []);
}

/** One provider from the bundled Jini provider plugin that the add-on names. */
export async function loadAnalyticsDestination({ loadModule, connection, warn }: { loadModule: LoadModule; connection: AnalyticsConnection; warn: () => void }): Promise<AnalyticsDestination> {
    const { registry, manifest } = await providerContributions({ loadModule, id: connection.providerPlugin, schema: manifestSchema });
    const provider = manifest.contributes.providers.find(item => item.contract === contract);
    if (!provider) throw new Error(connection.providerPlugin + ': no product analytics provider');
    const host = createPluginProviderHost({ contributions: registry, contracts: [{ contract,
        validate: ({ provider: port }) => hasMethods({ port, methods: ['capture'] }) ? undefined : 'expected a product analytics port' }] },
    { onError: warn });
    const defaults = Object.fromEntries(provider.settings.flatMap(setting => setting.default === undefined ? [] : [[setting.name, setting.default]]));
    const lease = await host.initialize({ contract, id: provider.id, input: { ...defaults, ...connection.values } },
        { factoryOptions: { describeTelemetryFailure } });
    if (!lease) {
        await host.dispose({});
        throw new Error(connection.providerPlugin + ': could not start');
    }
    return { port: lease.port as ProductAnalyticsPort, async dispose() {
        await lease.dispose({}).catch(warn);
        await host.dispose({});
    } };
}

/** The app version the desktop host passes to the server; a source checkout reports `dev`. */
export function appVersionFrom({ env }: { env: Readonly<Record<string, string | undefined>> }): string {
    return /^[0-9A-Za-z.+-]{1,32}$/.test(env.OM_APP_VERSION ?? '') ? env.OM_APP_VERSION! : 'dev';
}

export type ProductUsageHost = {
    track: TrackUsage;
    settings(required: Record<string, never>): ProductUsageSettings;
    setSettings(required: ProductUsageSettings): Promise<ProductUsageSettings>;
    refresh(required: Record<string, never>): Promise<void>;
    dispose(required: Record<string, never>): Promise<void>;
};
type HostInput = {
    db: Pick<SqlSession, 'query'>; context: CallContext; ids: IdPort; env: Readonly<Record<string, string | undefined>>;
    loadModule?: LoadModule;
    /** Read at each refresh, because add-ons and connections are bound after this host. */
    sources(required: Record<string, never>): AnalyticsSources | undefined;
};

export async function bindProductUsage(required: HostInput): Promise<ProductUsageHost> {
    const { db, context, loadModule } = required;
    const logger = createConsoleLogger({ prefix: '[usage events]' });
    const warn = () => logger.warn({ message: 'A usage destination is unavailable' });
    const stored = await readStoredUsage({ db, scope: context.scope, ids: required.ids });
    let enabled = stored.enabled;
    const usage = createProductUsage({ installationId: stored.installationId, appVersion: appVersionFrom(required), enabled: () => enabled },
        { onFailure: warn });
    const destinations = createDestinations({
        async find() {
            const sources = required.sources({});
            return sources && loadModule ? findAnalyticsConnections({ context, sources }) : [];
        },
        load: connection => loadAnalyticsDestination({ loadModule: loadModule!, connection, warn }),
        // A local store is added here as one more port, beside the connected providers.
        bind: ({ ports }) => usage.bind({ ports }),
    }, { onFailure: warn });
    return {
        track: usage.track,
        settings: () => ({ enabled }),
        async setSettings(value) {
            await writeStoredUsage({ db, scope: context.scope, value: { ...stored, enabled: value.enabled } });
            enabled = value.enabled;
            return { enabled };
        },
        refresh: () => destinations.refresh(),
        dispose: () => destinations.dispose(),
    };
}
