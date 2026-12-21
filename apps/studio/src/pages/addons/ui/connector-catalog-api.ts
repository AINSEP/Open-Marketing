import type { ConnectorCatalogPort } from '@jini-ai/connectors/ports';
import { z } from 'zod';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

const listingSchema = z.object({
  id: z.string(), name: z.string(), publisher: z.string(), title: z.string(),
  description: z.string(), version: z.string(), transport: z.enum(['remote', 'local']),
  remoteUrl: z.string().optional(), auth: z.enum(['oauth', 'headers', 'none']),
  requiredHeaders: z.array(z.string()), verifiedPublisher: z.boolean(), source: z.enum(['registry', 'curated', 'url']),
});
const pageSchema = z.object({ listings: z.array(listingSchema), nextCursor: z.string().nullable(), dropped: z.number(), stale: z.boolean() });

/** Read through the same authenticated catalog transport Studio uses for other tools. */
export function bindStudioConnectorCatalog({ api, runtime }: { api: StudioApiPort; runtime: StudioRuntime }): ConnectorCatalogPort {
  const list: ConnectorCatalogPort['list'] = async (input = {}) => {
    const result = await api.tool?.({ call: { name: 'om_connector_catalog', operationId: runtime.ids.next({}),
      input: { ...(input.query ? { query: input.query } : {}), ...(input.includeCommunity === undefined ? {} : { includeCommunity: input.includeCommunity }) } } });
    if (result && !result.ok) throw new Error(result.error.message);
    if (result?.value.status !== 'completed') throw new Error('CONNECTOR_REGISTRY_UNAVAILABLE: The catalog returned no listing page.');
    const parsed = pageSchema.safeParse(result.value.output);
    if (!parsed.success) throw new Error('CONNECTOR_REGISTRY_INVALID_RESPONSE: The workspace server returned an invalid connector catalog page.');
    return parsed.data;
  };
  return { list, async find({ id }) {
    const page = await list({ query: id, includeCommunity: true });
    return page.listings.find(listing => listing.id === id);
  } };
}
