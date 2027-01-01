import { unsentRefusal } from './unsent-refusal.js';
import { redactSecrets } from '@jini-ai/core/redaction';
import { createHash } from 'node:crypto';
import { createConnectorToolHandlers, findConnectorHandler, getConnectorsAgentToolCatalog, previewConnectorConnect } from '@jini-ai/connectors/tools';
import type { ConnectorCatalogPort, ConnectorListing } from '@jini-ai/connectors/ports';
import { OAuthError } from '@jini-ai/oauth';
import { ExternalMcpValidationError } from '@jini-ai/mcp/federation/hosted';
import type { bindHostedConnectors } from '../composition/hosted-connectors.js';
import type { AppError, CallContext } from '@open-marketing/contracts';
import { z } from 'zod';
import { activePrincipalId } from '../collections/authorize.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition } from './service-definition.js';

const searchText = z.string().trim().max(160).describe('App name, task or exact registry name to search for.');
const catalogQuery = z.strictObject({ query: searchText.optional(),
    includeCommunity: z.boolean().optional().describe('Include entries from unverified community publishers.') });
const findQuery = catalogQuery.extend({ query: searchText.min(1) });

/** Studio and the agent use the same workspace catalog binding. */
type ConnectorIntegration = { catalog: ConnectorCatalogPort; hosted?: ReturnType<typeof bindHostedConnectors>;
    deliverAuthUrl?(input: { context: CallContext; authUrl: string }): Promise<void> };

export function connectorCatalogDefinitions({ catalog, hosted, deliverAuthUrl }: ConnectorIntegration) {
    const metadata = getConnectorsAgentToolCatalog().find(entry => entry.name === 'find_connector');
    if (!metadata) throw new Error('The Jini connector catalog is missing find_connector');
    const find = findConnectorHandler({ catalog, installer: hosted?.installer ?? { connect: noInstaller, list: noInstaller, disconnect: noInstaller } });
    const discovery = serviceDefinition({
        name: metadata.name,
        capability: `Search the MCP connector catalog.
Use when: The owner needs a connector for an app or task. Use a single clear match. If several plausible entries match, show their publishers and verification status and ask which to use.
Arguments: Search with the app or task name. Community matches are included by default and remain marked as unverified. Set includeCommunity to false for verified publishers only.
Returns: The listing ID, title, publisher, description, transport, endpoint, authentication method and verification status for each match.
Fails when: Search input is invalid or the connector catalog reports a coded registry error`,
        schema: findQuery, policy: 'read', preservePrincipal: true,
        async invoke({ context, value, operationId, signal }) {
            try {
                const output = await find({ executionId: operationId ?? context.correlationId, operationId,
                    principal: { id: activePrincipalId(context.principal), roles: [context.principal.kind] },
                    run: { id: context.runId ?? context.correlationId }, input: { includeCommunity: true, ...value }, signal: signal ?? new AbortController().signal });
                return { ok: true, value: output };
            } catch (error) { return connectorFailure({ error }); }
        },
    });
    const browse = { ...serviceDefinition({
        name: 'om_connector_catalog',
        capability: `Browse the MCP connector catalog in Studio.
Use when: Opening the connector page or changing the catalog search or community filter.
Returns: Registry and curated listings with pagination, validation and cache status.
Fails when: The registry cannot return a valid page and no cached page is available`,
        schema: catalogQuery, policy: 'read', ownerOnly: true,
        async invoke({ value }) {
            try { return { ok: true, value: await catalog.list(value) }; }
            catch (error) { return connectorFailure({ error }); }
        },
    }),
        search: { keywords: ['connector marketplace', 'available app connectors', 'browse connector catalog'],
            queries: ['What app connectors are available in the marketplace?'] } };
    return [{ ...discovery, inputExample: metadata.inputExample }, { ...browse, inputExample: {} }, ...(hosted ? installerDefinitions({ catalog, hosted, deliverAuthUrl }) : [])];
}

// The published read handler takes the whole tool dependency shape, including the unused installer.
async function noInstaller(): Promise<never> {
    throw Object.assign(new Error('Connector installation is unavailable.'), { code: 'CONNECTOR_INSTALLER_UNAVAILABLE' });
}

/** Preserve safe, package-authored diagnostics at the existing OM error boundary. */
export function connectorFailure({ error }: { error: unknown }): { ok: false; error: AppError } {
    if (error instanceof OAuthError) return { ok: false, error: { code: 'unavailable', retryable: error.retryable, message: error.code + ': ' + error.message } };
    if (error instanceof ExternalMcpValidationError) return { ok: false, error: { code: 'invalid_input', retryable: false, message: 'CONNECTOR_INVALID_INPUT: ' + error.message } };
    const parsed = z.object({ code: z.unknown().optional(), message: z.string() }).safeParse(typeof error === 'string' ? { message: error } : error);
    const coded = z.string().regex(/^CONNECTOR_[A-Z_]{1,80}$/).safeParse(parsed.data?.code);
    const code = coded.success ? coded.data : 'CONNECTOR_SERVICE_ERROR';
    const detail = parsed.success ? parsed.data.message : 'The connector operation failed.';
    const message = redactSecrets({ input: detail }, { policy: 'aggressive' }).slice(0, 850);
    return { ok: false, error: { code: 'unavailable', retryable: false, message: code + ': ' + message } };
}

const target = z.strictObject({
    id: z.string().min(1).max(256).optional().describe('The catalog ID selected by the owner.'),
    url: z.string().max(2048).optional().describe('The HTTPS MCP endpoint supplied by the owner.'),
}).refine(value => (value.id === undefined) !== (value.url === undefined));

function installerDefinitions({ hosted, catalog, deliverAuthUrl }: ConnectorIntegration & { hosted: ReturnType<typeof bindHostedConnectors> }): OmToolDefinition[] {
    const metadata = getConnectorsAgentToolCatalog().find(entry => entry.name === 'connect_connector')!;
    const { installer } = hosted;
    const install = serviceDefinition({
        name: metadata.name, schema: target, policy: 'write',
        capability: `Connect an MCP server selected by the owner.
Use when: The catalog has a single clear match, the owner selected an entry, or the owner provided a specific HTTPS MCP endpoint.
Arguments: Supply exactly one catalog ID or HTTPS endpoint URL.
Returns: The saved connection ID and status. If authentication is required, the owner receives the sign-in link.
Side effects: Saves a workspace connector after the owner approves the exact target.
Fails when: The choice is missing or stale, approval is declined, or installation or OAuth returns a coded error`,
        async prepareReview({ context, value }) {
            try {
                const listing = value.id ? await catalog.find({ id: value.id }) : undefined;
                const reviewedCatalog = { ...catalog, find: async () => listing };
                const preview = await previewConnectorConnect({ catalog: reviewedCatalog, input: value });
                const runId = context.runId ?? (context.principal.kind === 'agent' ? context.principal.runId : undefined);
                return { ok: true, value: { reviewTitle: preview.summary, reviewFacts: preview.facts.map(fact => ({ ...fact })),
                    ...(runId ? { connectorRunId: runId } : {}), ...(listing ? { connectorTargetDigest: listingDigest({ listing }) } : {}) } };
            } catch (error) { return connectorFailure({ error }); }
        },
        async invoke({ context, value }) {
            // Studio invokes this after the owner has explicitly pressed Connect.
            if (context.principal.kind !== 'owner') return approvalRequired();
            try {
                if (value.url === undefined) return await installListing({ catalog, installer, id: value.id! });
                const result = await installer.connect({ url: value.url });
                return { ok: true, value: result };
            } catch (error) { return connectorFailure({ error }); }
        },
    });
    const connect = { ...install, delegatedOwnerApproval: true as const, inputExample: metadata.inputExample,
        async invoke(input: Parameters<typeof install.invoke>[0]) {
            if (input.reviewed) return runApprovedConnector({ ...input, catalog, installer, deliverAuthUrl });
            if (input.context.principal.kind === 'owner') return install.invoke(input);
            return approvalRequired();
        },
    };
    const list = { ...serviceDefinition({
        name: 'om_connectors_list', schema: z.strictObject({}), policy: 'read', ownerOnly: true,
        capability: 'List installed MCP connectors.\nUse when: Checking connection or sign-in status.\nReturns: Saved connector IDs and statuses.\nFails when: The workspace connector store is unavailable.',
        async invoke() {
            try { return { ok: true, value: await installer.list() }; }
            catch (error) { return connectorFailure({ error }); }
        },
    }),
        search: { keywords: ['installed connectors', 'connected apps', 'connector status'],
            queries: ['Which app connectors have I already installed?'] } };
    const disconnect = { ...serviceDefinition({
        name: 'om_connector_disconnect', schema: z.strictObject({ id: z.string().min(1).max(128).describe('Installed connector ID.') }),
        policy: 'write', ownerOnly: true,
        capability: 'Disconnect an installed MCP connector.\nUse when: The owner selects Disconnect in Studio.\nReturns: A disconnect receipt.\nFails when: The installed connector is missing or its removal fails.',
        async invoke({ value }) {
            try { await installer.disconnect(value.id); return { ok: true, value: { disconnected: true } }; }
            catch (error) { return connectorFailure({ error }); }
        },
    }),
        search: { keywords: ['disconnect app connector', 'remove installed connector'],
            queries: ['Disconnect the app connector I installed.'] } };
    return [connect, { ...list, inputExample: {} }, { ...disconnect, inputExample: { id: 'fixture' } }];
}

function approvalRequired() {
    const error = Object.assign(new Error('Connector approval is required.'), { code: 'CONNECTOR_APPROVAL_REQUIRED' });
    return unsentRefusal({ result: connectorFailure({ error }) });
}

async function installListing({ catalog, installer, id }: { catalog: ConnectorCatalogPort; installer: ReturnType<typeof bindHostedConnectors>['installer']; id: string }) {
    let listing;
    try {
        listing = await catalog.find({ id });
        if (!listing) throw Object.assign(new Error('The requested connector could not be found.'), { code: 'CONNECTOR_NOT_FOUND' });
    } catch (error) { return unsentRefusal({ result: connectorFailure({ error }) }); }
    return { ok: true as const, value: await installer.connect({ listing }) };
}

async function runApprovedConnector({ context, input, operationId, signal, reviewed, catalog, installer, deliverAuthUrl }: {
    context: CallContext; input: unknown; operationId?: string; signal?: AbortSignal;
    reviewed?: Parameters<ReturnType<typeof serviceDefinition>['invoke']>[0]['reviewed'];
    catalog: ConnectorCatalogPort; installer: ReturnType<typeof bindHostedConnectors>['installer']; deliverAuthUrl?: ConnectorIntegration['deliverAuthUrl'];
}) {
    const runId = typeof reviewed?.arguments.connectorRunId === 'string' ? reviewed.arguments.connectorRunId : context.runId;
    let installing = false;
    const handlers = createConnectorToolHandlers({
        catalog: reviewedCatalog({ catalog, digest: reviewed?.arguments.connectorTargetDigest }),
        installer: { ...installer, connect(request) {
            installing = true;
            return installer.connect(request);
        } },
        // The person already answered. A changed target is not their "no", so it must not be reported as one.
        askHuman: async ({ description }) => {
            if (JSON.stringify(reviewed?.arguments.reviewFacts) !== JSON.stringify(description.facts)) throw staleTarget();
            return { confirmed: true };
        },
        deliverAuthUrl: async ({ authUrl }) => { await deliverAuthUrl?.({ context: { ...context, runId }, authUrl }); },
    });
    try {
        const value = await handlers.connect_connector!({ executionId: operationId ?? context.correlationId, operationId,
            principal: { id: activePrincipalId(context.principal), roles: [context.principal.kind] }, run: { id: runId ?? context.correlationId },
            input, signal: signal ?? new AbortController().signal });
        return { ok: true as const, value };
    } catch (error) {
        const result = connectorFailure({ error });
        return installing ? result : unsentRefusal({ result });
    }
}


function staleTarget(): Error {
    return Object.assign(new Error('The connector target changed since approval.'), { code: 'CONNECTOR_APPROVAL_STALE' });
}

function reviewedCatalog({ catalog, digest }: { catalog: ConnectorCatalogPort; digest: unknown }): ConnectorCatalogPort {
    return { ...catalog, async find(input) {
        const listing = await catalog.find(input);
        if (listing && listingDigest({ listing }) !== digest) throw staleTarget();
        return listing;
    } };
}

function listingDigest({ listing }: { listing: ConnectorListing }): string {
    return createHash('sha256').update(JSON.stringify([listing.id, listing.title, listing.publisher, listing.transport,
        listing.remoteUrl, listing.auth, listing.requiredHeaders, listing.verifiedPublisher, listing.version])).digest('hex');
}
