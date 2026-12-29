/** Wires usage events: the saved switch and install ID, the local store, and whichever product-analytics
 * add-on is connected. Core names no service; an add-on declares what it provides and which provider runs it. */
import type { ProductAnalyticsPort } from '@jini-ai/core/contracts/observability';
import type { ObservabilityReader } from '@jini-ai/core/contracts/observability-module';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { describeTelemetryFailure } from '@jini-ai/observability';
import { openDefaultLocalTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';
import { dirname, join } from 'node:path';
import type { CallContext, IdPort, SqlSession } from '@open-marketing/contracts';
import { createDestinations, type AnalyticsConnection, type AnalyticsDestination } from '../product-usage/destinations.js';
import { readStoredUsage, writeStoredUsage, type UsageSwitch } from '../product-usage/settings.js';
import { createProductUsage, type TrackUsage } from '../product-usage/usage.js';
import { appVersionFrom } from './app-version.js';
import type { ClearTrace } from './trace-clear.js';
export { appVersionFrom };
import { findProviderConnections, loadProvider, type LoadModule, type ProviderSources } from './connected-providers.js';

const kind = { contract: 'product_analytics', methods: ['capture'] };

/** Every switched-on add-on that provides product analytics and has a saved connection. */
export function findAnalyticsConnections({ context, sources }: { context: CallContext; sources: ProviderSources }): Promise<AnalyticsConnection[]> {
    return findProviderConnections({ context, sources, provides: 'product-analytics' });
}

export function loadAnalyticsDestination(required: { loadModule: LoadModule; connection: AnalyticsConnection; warn: () => void }): Promise<AnalyticsDestination> {
    return loadProvider<ProductAnalyticsPort>({ ...required, kind }, { factoryOptions: { describeTelemetryFailure } });
}

export const localUsageFile = 'product-usage.sqlite';

/** Saved events are pruned at this age, and oldest first above this size, whichever comes first. */
export const localUsageRetention = { maxAgeMs: 60 * 24 * 60 * 60 * 1000, maxBytes: 50 * 1024 * 1024 } as const;

type LocalUsage = { ports: readonly ProductAnalyticsPort[]; read?: ObservabilityReader['readProductUsage']; clear?: ClearTrace; close(): Promise<void> };

/** Jini's local trace store, used only for its product event port and read. A store that cannot open
 * is reported and never stops the app. */
function openLocalUsage(required: { appVersion: string; enabled: () => boolean; warn: () => void }, optional: { path?: string } = {}): LocalUsage {
    const none = { ports: [], close: async () => {} };
    const { path } = optional;
    if (!path) return none;
    const store = openDefaultLocalTrace({ appName: 'open-marketing', dataDir: dirname(path) },
        { path, localProductAnalytics: true, retention: localUsageRetention, capture: 'metadata',
            appVersion: required.appVersion, onFailure: required.warn });
    if (!store?.productAnalytics) return none;
    // Opening starts the pruning, which must also run on a launch that records nothing.
    void store.open().catch(required.warn);
    const read = store.timings.readProductUsage;
    return { ports: [store.productAnalytics], close: () => store.close(), clear: request => store.clear(request),
        ...(read && { read: async query => ({ ...await read(query), recording: required.enabled() }) }) };
}

export type ProductUsageHost = UsageSwitch & {
    track: TrackUsage;
    /** Saved events for the Observability page. Absent without a local store. */
    read?: ObservabilityReader['readProductUsage'];
    /** Deletes saved events. Absent without a local store. */
    clear?: ClearTrace;
    refresh(required: Record<string, never>): Promise<void>;
    dispose(required: Record<string, never>): Promise<void>;
};
type HostInput = {
    db: Pick<SqlSession, 'query'>; context: CallContext; ids: IdPort; env: Readonly<Record<string, string | undefined>>;
    loadModule?: LoadModule;
    /** The local trace file. Events are saved beside it; absent saves none. They get a file of their own,
     * so the trace's limits neither shorten nor lift `localUsageRetention`. */
    trace?: { path: string };
    /** Read at each refresh, because add-ons and connections are bound after this host. */
    sources(required: Record<string, never>): ProviderSources | undefined;
};

export async function bindProductUsage(required: HostInput): Promise<ProductUsageHost> {
    const { db, context, loadModule } = required;
    const logger = createConsoleLogger({ prefix: '[usage events]' });
    const warn = () => logger.warn({ message: 'A usage destination is unavailable' });
    const stored = await readStoredUsage({ db, scope: context.scope, ids: required.ids });
    let enabled = stored.enabled;
    const appVersion = appVersionFrom(required);
    const usage = createProductUsage({ installationId: stored.installationId, appVersion, enabled: () => enabled },
        { onFailure: warn });
    const local = openLocalUsage({ appVersion, enabled: () => enabled, warn }, { ...(required.trace && { path: join(dirname(required.trace.path), localUsageFile) }) });
    // Events reach the local store from the first one, before any add-on has loaded.
    usage.bind({ ports: local.ports });
    const destinations = createDestinations({
        async find() {
            const sources = required.sources({});
            return sources && loadModule ? findAnalyticsConnections({ context, sources }) : [];
        },
        load: connection => loadAnalyticsDestination({ loadModule: loadModule!, connection, warn }),
        bind: ({ ports }) => usage.bind({ ports: [...local.ports, ...ports] }),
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
        ...(local.read && { read: local.read }),
        ...(local.clear && { clear: local.clear }),
        async dispose() {
            await destinations.dispose();
            usage.bind({ ports: [] });
            await local.close();
        },
    };
}
