import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRegistryClient, curatedFromConfig, filterListings, mergeCurated, type RegistryClientDeps } from '@jini-ai/connectors/catalog';
import type { Clock, ConnectorCatalogPort, ConnectorListing, ListingCache } from '@jini-ai/connectors/ports';

type RegistryPorts = RegistryClientDeps & { cache: ListingCache; clock: Clock };

type Offered = { directory: string; skipped(input: { file?: string }): void };

/** Every server definition in the folder, in file name order. An unreadable folder or file is
 * reported and skipped, so the rest of the catalog still works. */
async function offeredConnectors({ directory, skipped }: Offered): Promise<ConnectorListing[]> {
    let files: string[];
    try { files = await readdir(directory); }
    catch { /* The skip callback reports the unreadable directory to the catalog owner. */ skipped({}); return []; }
    const listings: ConnectorListing[] = [];
    for (const file of files.filter(name => name.endsWith('.json')).sort()) {
        try { listings.push(...curatedFromConfig({ entries: [JSON.parse(await readFile(join(directory, file), 'utf8'))] })); }
        catch { /* Report the skipped file while keeping other valid listings. */ skipped({ file }); }
    }
    return mergeCurated({ registry: [], curated: listings });
}

/** Put the connectors offered without a search ahead of the pages from Jini's MCP registry client. */
export function bindConnectorCatalog(required: RegistryPorts & Offered): ConnectorCatalogPort {
    const registry = createRegistryClient(required);
    let offered: Promise<ConnectorListing[]> | undefined;
    const curatedListings = () => offered ??= offeredConnectors(required);
    return {
        async list(input = {}) {
            const query = input.query?.trim().toLowerCase() ?? '';
            const curated = await curatedListings();
            const curatedIds = new Set(curated.map(listing => listing.id));
            const page = await registry.list(query ? { search: query } : {});
            const matches = curated.filter(listing => [listing.title, listing.name, listing.description]
                .some(text => text.toLowerCase().includes(query)));
            const remaining = page.listings.filter(listing => !curatedIds.has(listing.id));
            const listings = filterListings({ listings: [...matches, ...remaining] }, { includeCommunity: input.includeCommunity ?? true });
            return { ...page, listings };
        },
        async find({ id }) {
            const match = (await curatedListings()).find(listing => listing.id === id);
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
