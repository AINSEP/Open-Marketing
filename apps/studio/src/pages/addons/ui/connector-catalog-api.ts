import type { ConnectorCatalogPort } from '@jini-ai/connectors/ports';
import { z } from 'zod';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

const listingSchema = z.object({
  id: z.string(), name: z.string(), publisher: z.string(), title: z.string(),
  description: z.string(), version: z.string(), transport: z.enum(['remote', 'local']),
  remoteUrl: z.string().optional(), auth: z.enum(['oauth', 'headers', 'none', 'unknown']),
  requiredHeaders: z.array(z.string()), verifiedPublisher: z.boolean(), source: z.enum(['registry', 'curated', 'folder', 'url']),
  publisherName: z.string().optional(), iconUrl: z.string().optional(),
});
const pageSchema = z.object({ listings: z.array(listingSchema), nextCursor: z.string().nullable(), dropped: z.number(), stale: z.boolean() });

/** Read through the same authenticated catalog transport Studio uses for other tools. */
export function bindStudioConnectorCatalog({ api, runtime }: { api: StudioApiPort; runtime: StudioRuntime }): ConnectorCatalogPort {
  const list: ConnectorCatalogPort['list'] = async (input = {}) => {
    const result = await api.tool?.({ call: { name: 'om_connector_catalog', operationId: runtime.ids.next({}),
      input: { ...(input.query ? { query: input.query } : {}), ...(input.includeCommunity === undefined ? {} : { includeCommunity: input.includeCommunity }) } } });
    if (result && !result.ok) throw new Error(connectorErrorText({ ...result.error, fallbackCode: 'CONNECTOR_REGISTRY_UNAVAILABLE' }));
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

const installedSchema = z.array(z.object({
  id: z.string(), listingId: z.string().optional(), title: z.string(), transport: z.enum(['remote', 'local']),
  url: z.string().nullable(), auth: z.enum(['oauth', 'headers', 'none']), status: z.enum(['connected', 'needs_auth', 'disabled']),
}));
const connectSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('connected'), serverId: z.string() }),
  z.object({ status: z.literal('disabled'), serverId: z.string() }),
  z.object({ status: z.literal('needs_auth'), serverId: z.string(), authUrl: z.url({ protocol: /^https?$/ }).optional() }),
]);

export function bindStudioConnectorInstaller({ api, runtime }: { api: StudioApiPort; runtime: StudioRuntime }): import('@jini-ai/connectors/ports').ConnectorInstaller {
  return {
    async list() {
      const receipt = await api.tool?.({ call: { name: 'om_connectors_list', input: {}, operationId: runtime.ids.next({}) } });
      return installedSchema.parse(completeConnectorAction({ receipt }));
    },
    async connect(request) {
      const input: Record<string, string> = 'listing' in request ? { id: request.listing.id } : { url: request.url };
      const receipt = await api.tool?.({ call: { name: 'connect_connector', input, operationId: runtime.ids.next({}) } });
      return connectSchema.parse(completeConnectorAction({ receipt }));
    },
    async disconnect(id) {
      const receipt = await api.tool?.({ call: { name: 'om_connector_disconnect', input: { id }, operationId: runtime.ids.next({}) } });
      completeConnectorAction({ receipt });
    },
  };
}

function completeConnectorAction({ receipt }: { receipt?: Awaited<ReturnType<NonNullable<StudioApiPort['tool']>>> }) {
  if (receipt && !receipt.ok) throw new Error(connectorErrorText({ ...receipt.error, fallbackCode: 'CONNECTOR_SERVICE_ERROR' }));
  if (receipt?.value.status !== 'completed') throw new Error('CONNECTOR_SERVICE_UNAVAILABLE: The server did not complete the connector operation.');
  return receipt.value.output;
}


/** Preserve domain codes already present in OM error messages. */
function connectorErrorText({ message, code, fallbackCode }: { message: string; code?: unknown; fallbackCode: string }): string {
  if (/^(?:CONNECTOR|OAUTH)_[A-Z0-9_]+: /.test(message)) return message;
  const domainCode = typeof code === 'string' && /^(?:CONNECTOR|OAUTH)_[A-Z0-9_]+$/.test(code) ? code : undefined;
  return (domainCode ?? fallbackCode) + ': ' + message;
}
