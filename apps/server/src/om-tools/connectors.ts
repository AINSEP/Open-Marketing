import { findConnectorHandler, getConnectorsAgentToolCatalog } from '@jini-ai/connectors/tools';
import type { ConnectorCatalogPort } from '@jini-ai/connectors/ports';
import type { AppError } from '@open-marketing/contracts';
import { z } from 'zod';
import { activePrincipalId } from '../collections/authorize.js';
import { serviceDefinition } from './service-definition.js';

const searchText = z.string().trim().max(160).describe('App name, task or exact registry name to search for.');
const catalogQuery = z.strictObject({ query: searchText.optional(),
    includeCommunity: z.boolean().optional().describe('Include entries from unverified community publishers.') });
const findQuery = catalogQuery.extend({ query: searchText.min(1) });

/** Studio and the agent use the same workspace catalog binding. */
export function connectorCatalogDefinitions({ catalog }: { catalog: ConnectorCatalogPort }) {
    const metadata = getConnectorsAgentToolCatalog().find(entry => entry.name === 'find_connector');
    if (!metadata) throw new Error('The Jini connector catalog is missing find_connector');
    const find = findConnectorHandler({ catalog, installer: { connect: noInstaller, list: noInstaller, disconnect: noInstaller } });
    const discovery = serviceDefinition({
        name: metadata.name,
        capability: `Search the MCP connector catalog.
Use when: The owner needs a connector for an app or task. Present the matching catalog entries and ask the owner which connector to use, even when there is one match.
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
    const browse = serviceDefinition({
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
    });
    return [{ ...discovery, inputExample: metadata.inputExample }, { ...browse, inputExample: {} }];
}

// The published read handler takes the whole tool dependency shape, including the unused installer.
async function noInstaller(): Promise<never> {
    throw new Error('Connector installation is unavailable.');
}

/** Preserve safe, package-authored diagnostics at the existing OM error boundary. */
function connectorFailure({ error }: { error: unknown }): { ok: false; error: AppError } {
    const coded = z.object({ code: z.string().regex(/^CONNECTOR_[A-Z_]+$/), message: z.string().max(850) }).safeParse(error);
    return { ok: false, error: { code: 'unavailable', retryable: true,
        message: coded.success ? coded.data.code + ': ' + coded.data.message : 'Connector catalog is unavailable.' } };
}
