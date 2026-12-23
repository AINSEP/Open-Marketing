import { createRequire } from 'node:module';
import { createRegistryClient, curatedFromConfig, filterListings, mergeCurated, type RegistryClientDeps } from '@jini-ai/connectors/catalog';
import type { Clock, ConnectorCatalogPort, ListingCache } from '@jini-ai/connectors/ports';

type RegistryPorts = RegistryClientDeps & { cache: ListingCache; clock: Clock };

const require = createRequire(import.meta.url);
/** The connectors offered without a search, from the server definitions Jini ships as samples. */
const offered = ['notion', 'linear', 'composio'];

/** Put the offered connectors ahead of the pages from Jini's MCP registry client. */
export function bindConnectorCatalog(required: RegistryPorts): ConnectorCatalogPort {
    const registry = createRegistryClient(required);
    const entries = offered.map(name => require(`@jini-ai/connectors/samples/connectors/${name}.json`) as unknown);
    const curated = mergeCurated({ registry: [], curated: curatedFromConfig({ entries }) });
    const curatedIds = new Set(curated.map(listing => listing.id));
    return {
        async list(input = {}) {
            const query = input.query?.trim().toLowerCase() ?? '';
            const page = await registry.list(query ? { search: query } : {});
            const matches = curated.filter(listing => [listing.title, listing.name, listing.description]
                .some(text => text.toLowerCase().includes(query)));
            const remaining = page.listings.filter(listing => !curatedIds.has(listing.id));
            const listings = filterListings({ listings: [...matches, ...remaining] }, { includeCommunity: input.includeCommunity ?? true });
            return { ...page, listings };
        },
        async find({ id }) {
            const match = curated.find(listing => listing.id === id);
            if (match) return match;
            const page = await registry.list({ search: id });
            return page.listings.find(listing => listing.id === id);
        },
    };
}

/** Keep at most 32 registry query pages per boot. The registry client owns their TTL. */
export function createConnectorListingCache(_required: Record<string, never>): ListingCache {
    const entries = new Map<string, { value: string; expiresAtMs: number }>();
    return {
        get({ key, nowMs }) {
            const entry = entries.get(key);
            if (entry && entry.expiresAtMs > nowMs) return entry.value;
            entries.delete(key);
        },
        set({ key, value, expiresAtMs }) {
            entries.delete(key);
            entries.set(key, { value, expiresAtMs });
            const oldest = entries.keys().next().value;
            if (entries.size > 32 && oldest !== undefined) entries.delete(oldest);
        },
    };
}
