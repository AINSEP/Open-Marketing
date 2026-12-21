import { createRegistryClient, filterListings, mergeCurated, type RegistryClientDeps } from '@jini-ai/connectors/catalog';
import type { Clock, ConnectorCatalogPort, ListingCache } from '@jini-ai/connectors/ports';
import { curatedConnectors } from './connector-curated.js';

type RegistryPorts = RegistryClientDeps & { cache: ListingCache; clock: Clock };

/** Compose the product's curated catalog with Jini's MCP registry client. */
export function bindConnectorCatalog(required: RegistryPorts): ConnectorCatalogPort {
    const registry = createRegistryClient(required);
    const curated = mergeCurated({ registry: [], curated: curatedConnectors });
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
