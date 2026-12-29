import { connectorGrantsPath } from '@open-marketing/contracts';
import { join } from 'node:path';
import type { RegistryFetch } from '@jini-ai/connectors/ports';
import type { OAuthHttpPorts } from '@jini-ai/oauth';
import type { CallContext, ClockPort, IdPort, ObserverPort, Outcome } from '@open-marketing/contracts';
import type { KeyringConfiguration } from '@open-marketing/credentials';
import { beginConnectorBrowserSignIn, completeConnectorBrowserSignIn, handleConnectorAction, handleConnectorGrantRequest } from '../inbound/connectors.js';
import type { FrontendSessions } from '../inbound/frontend.js';
import { connectorCatalogDefinitions } from '../om-tools/connectors.js';
import type { OmTools } from '../om-tool-types.js';
import { runMigrations } from '../platform/jini-compat/db/src/index.js';
import type { HttpRequest } from '../ports.js';
import type { bindServerDatabase } from './database.js';
import { bindConnectorCatalog, createConnectorListingCache } from './connectors-catalog.js';
import { bindHostedConnectors, bindHostedConnectorFederation, connectorOAuthPath } from './hosted-connectors.js';
import { loadMigrations, migrateConnectorVault } from './migrations.js';

export async function migrateBootConnectorDatabase({ database, clock, readSql }: {
    database: ReturnType<typeof bindServerDatabase>;
    clock: ClockPort;
    readSql: Parameters<typeof loadMigrations>[0]['readSql'];
}) {
    const migrations = await loadMigrations({ readSql });
    await migrateConnectorVault({ kernel: database.kernel, clock });
    await runMigrations({ pool: database.pool, migrations }, { observer: database.observe });
}

export function composeBootConnectors(required: {
    kernel: Parameters<typeof bindHostedConnectors>[0]['kernel'];
    context: CallContext;
    clock: ClockPort;
    ids: IdPort;
    observer: ObserverPort;
    origin(): string | null;
    randomToken(): string;
    stateRoot: string;
    masterHex?: string;
    http?: OAuthHttpPorts;
    loadCredentialMaster?(input: { configuration: KeyringConfiguration; masterHex?: string }): Promise<Outcome<Uint8Array>>;
    registryFetch?: RegistryFetch;
    /** Server definitions offered without a search. */
    connectorsDirectory: string;
    federation?: Parameters<typeof bindHostedConnectorFederation>[0]['federation'];
    deliverAuthUrl: FrontendSessions['connectorSignIn'];
}) {
    const { context, http, loadCredentialMaster, federation, registryFetch, deliverAuthUrl } = required;
    const hosted = http && loadCredentialMaster ? bindHostedConnectors({
        kernel: required.kernel, workspaceId: context.scope.workspaceId, principalId: context.scope.ownerId,
        clock: required.clock, observer: required.observer, http, origin: required.origin,
        async loadKey() {
            const loaded = await loadCredentialMaster({ configuration: { hkdfSalt: 'io.github.ainsep.openmarketing.credentials.v1',
                envVarName: 'OM_CREDENTIAL_KEY', keyFilePath: join(required.stateRoot, 'credentials.key') }, masterHex: required.masterHex });
            if (!loaded.ok) throw new Error(loaded.error.message);
            return loaded.value;
        },
    }) : undefined;
    return {
        grantInstaller: hosted?.installer,
        federation: hosted && federation ? bindHostedConnectorFederation({ hosted, federation, context }) : undefined,
        definitions: registryFetch ? connectorCatalogDefinitions({ hosted, deliverAuthUrl,
            catalog: bindConnectorCatalog({ fetch: registryFetch, cache: createConnectorListingCache({}),
                clock: { nowMs: () => required.clock.now({}) }, directory: required.connectorsDirectory,
                skipped: ({ file }) => required.observer.observe({ operation: 'server.connectors.catalog' + (file ? '.' + file : ''),
                    outcome: 'unavailable', correlationId: context.correlationId, traceId: context.traceId }) }),
        }) : [],
        routes: connectorRoutes({ hosted, randomToken: required.randomToken, ids: required.ids, observer: required.observer }),
    };
}

function connectorRoutes({ hosted, randomToken, ids, observer }: {
    hosted?: ReturnType<typeof bindHostedConnectors>;
    randomToken(): string;
    ids: IdPort;
    observer: ObserverPort;
}) {
    return {
        callback({ request, context }: { request: HttpRequest; context(): CallContext }) {
            if (hosted && request.method === 'GET' && request.path.startsWith(connectorOAuthPath + '/callback/'))
                return completeConnectorBrowserSignIn({ request, hosted, observer, context: context() });
        },
        action({ request, context, tools }: { request: HttpRequest; context: CallContext; tools?: OmTools }) {
            if (hosted && request.method === 'GET' && request.path.startsWith(connectorOAuthPath + '/start/'))
                return beginConnectorBrowserSignIn({ request, hosted, randomToken });
            if (request.path === connectorGrantsPath)
                return handleConnectorGrantRequest({ request, context, grants: tools?.connectorGrants, installer: hosted?.installer });
            if (tools && request.path.startsWith('/api/connectors/'))
                return handleConnectorAction({ request, context, tools, operationId: ids.next({}) });
        },
    };
}
