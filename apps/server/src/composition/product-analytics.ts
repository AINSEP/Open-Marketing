/** Wires usage events: the saved switch and install ID, and whichever product-analytics add-on is
 * connected. Core names no service; an add-on declares what it provides and which provider runs it. */
import type { ProductAnalyticsPort } from '@jini-ai/core/contracts/observability';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { describeTelemetryFailure } from '@jini-ai/observability';
import type { CallContext, IdPort, SqlSession } from '@open-marketing/contracts';
import { createDestinations, type AnalyticsConnection, type AnalyticsDestination } from '../product-usage/destinations.js';
import { readStoredUsage, writeStoredUsage, type UsageSwitch } from '../product-usage/settings.js';
import { createProductUsage, type TrackUsage } from '../product-usage/usage.js';
import { findProviderConnections, loadProvider, type LoadModule, type ProviderSources } from './connected-providers.js';

const kind = { contract: 'product_analytics', methods: ['capture'] };

/** Every switched-on add-on that provides product analytics and has a saved connection. */
export function findAnalyticsConnections({ context, sources }: { context: CallContext; sources: ProviderSources }): Promise<AnalyticsConnection[]> {
    return findProviderConnections({ context, sources, provides: 'product-analytics' });
}

export function loadAnalyticsDestination(required: { loadModule: LoadModule; connection: AnalyticsConnection; warn: () => void }): Promise<AnalyticsDestination> {
    return loadProvider<ProductAnalyticsPort>({ ...required, kind }, { factoryOptions: { describeTelemetryFailure } });
}

/** The app version the desktop host passes to the server; a source checkout reports `dev`. */
export function appVersionFrom({ env }: { env: Readonly<Record<string, string | undefined>> }): string {
    return /^[0-9A-Za-z.+-]{1,32}$/.test(env.OM_APP_VERSION ?? '') ? env.OM_APP_VERSION! : 'dev';
}

export type ProductUsageHost = UsageSwitch & {
    track: TrackUsage;
    refresh(required: Record<string, never>): Promise<void>;
    dispose(required: Record<string, never>): Promise<void>;
};
type HostInput = {
    db: Pick<SqlSession, 'query'>; context: CallContext; ids: IdPort; env: Readonly<Record<string, string | undefined>>;
    loadModule?: LoadModule;
    /** Read at each refresh, because add-ons and connections are bound after this host. */
    sources(required: Record<string, never>): ProviderSources | undefined;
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
