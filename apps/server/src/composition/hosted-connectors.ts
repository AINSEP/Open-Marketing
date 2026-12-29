import { hostedConnectionId } from '../connector-tool-name.js';
import { createHash } from 'node:crypto';
import { createMcpFederationInstaller } from '@jini-ai/connectors/mcp';
import { SqlSecretsVaultRepo } from '@jini-ai/db/secrets-vault';
import { SqlExternalMcpServerRepo } from '@jini-ai/mcp/federation/hosted/external-mcp-repo';
import { applyExternalMcpAccess, externalMcpAccessSnapshot, ExternalMcpSecretStoreUnconfiguredError, ExternalMcpValidationError,
    openExternalMcpOAuthPayload, resolveExternalMcpAuthMode, resolveExternalMcpOAuthStatus, sealExternalMcpOAuthPayload,
    type HostedMcpStorePorts } from '@jini-ai/mcp/federation/hosted';
import { createDeviceAuthorizationStore, createHostedMcpSignInService, type HostedMcpSignInPorts } from '@jini-ai/integrations/api-connections/hosted-mcp';
import { AesGcmSecretSealer, FixedRootKeyKeyring, formatAad } from '@jini-ai/platform/secrets';
import { createVaultMetaParsers, InMemoryVaultRepo, SecretsVaultService } from '@jini-ai/platform/secrets/credential-sets';
import { assertCredentialFreeField, assertCredentialToken, CREDENTIAL_MESSAGES, CREDENTIAL_TOKEN_LIMIT,
    CredentialInputError, credentialTokenHint, normalizeCredentialToken } from '@jini-ai/platform/secrets/credential-token';
import { VaultError, type KeyringPort } from '@jini-ai/core/contracts/vault';
import { redactSecrets } from '@jini-ai/core/redaction';
import { createIssuerBoundDiscoveryPolicy, defaultOAuthMessages, discoverProtectedResourceMetadata, OAuthError, oauthFlowOperations,
    type OAuthHttpPorts } from '@jini-ai/oauth';
import { boundedJsonSchema, type ClockPort, type ObserverPort } from '@open-marketing/contracts';

export const connectorOAuthPath = '/api/connectors/oauth';
type RepoKernel = ConstructorParameters<typeof SqlExternalMcpServerRepo>[0]['kernel'];
type VaultKernel = ConstructorParameters<typeof SqlSecretsVaultRepo>[0]['kernel'];

export function bindHostedConnectors(required: {
    kernel: RepoKernel; workspaceId: string; principalId: string; clock: ClockPort; observer: ObserverPort;
    origin(): string | null; loadKey(): Promise<Uint8Array>; http: OAuthHttpPorts;
}) {
    const clock = { nowMs: () => required.clock.now({}) };
    const keyring = connectorKeyring(required);
    const sealer = new AesGcmSecretSealer({ keyring });
    const ports = connectorStorePorts({});
    const vaultRepo = new SqlSecretsVaultRepo({ kernel: required.kernel as RepoKernel & VaultKernel });
    const repo = new SqlExternalMcpServerRepo({ kernel: required.kernel, vaultRepo, tables: { servers: 'external_mcp_servers', vault: 'secrets_vault' }, vaultErrors: ports.vaultErrors });
    const scope = { repo, keyring, sealer, clock, workspaceId: required.workspaceId };
    const oauth = createHostedMcpSignInService({
        ...scope, httpPorts: required.http, devices: createDeviceAuthorizationStore(),
        ports: signInPorts({ ports, observer: required.observer }),
    });
    const callback = ({ serverId }: { serverId: string }) => {
        const origin = required.origin();
        if (!origin) throw new Error('Connector callback origin is unavailable.');
        return origin + connectorOAuthPath + '/callback/' + encodeURIComponent(serverId);
    };
    // OAuth listings have no discoverable tools yet. admit() publishes every name after authenticated tools/list.
    const installer = createMcpFederationInstaller({ allowedToolNames: [], ...scope, principalId: required.principalId, ports,
        oauth: { beginConnect: input => oauth.beginConnect({ ...input, redirectUri: callback(input) }), disconnect: oauth.disconnect },
        redirectUri: callback,
        // A catalog entry that does not say how to sign in is asked, so it needs a way to reach its address.
        http: required.http, discoverResourceMetadata: discoverProtectedResourceMetadata,
    });
    return { installer, oauth, callback, repo, async admit({ serverId, names }: { serverId: string; names: readonly string[] }) {
        const row = await repo.findByServerId({ workspaceId: required.workspaceId, serverId });
        if (!row?.enabled || row.allowedToolNames === JSON.stringify(names)) return;
        await applyExternalMcpAccess({ ...scope, principalId: required.principalId, serverId, expected: externalMcpAccessSnapshot({ record: row }),
            access: { enabled: true, allowedToolNames: names, writeAllowedToolNames: [] } });
    } };
}

function connectorKeyring({ loadKey }: { loadKey(): Promise<Uint8Array> }): KeyringPort {
    const open = async () => new FixedRootKeyKeyring({ hex: Buffer.from(await loadKey()).toString('hex'), hkdfSalt: 'io.github.ainsep.openmarketing.hosted-connectors.v1' });
    return {
        async activeKey(input) { return (await open()).activeKey(input); },
        async derive(input) { return (await open()).derive(input); },
        async deriveSigningSecret(input) { return (await open()).deriveSigningSecret(input); },
    };
}

function connectorStorePorts(_required: Record<string, never>): HostedMcpStorePorts {
    return {
        vault: { createService: deps => new SecretsVaultService(deps), createMemoryRepo: () => new InMemoryVaultRepo({}) },
        vaultErrors: { create: input => new VaultError(input) },
        metaParsers: ({ validateMeta }) => createVaultMetaParsers({}, { parsers: {
            'mcp-auth': ({ meta }) => validateMeta({ kind: 'mcp-auth', meta: parseVaultMeta({ meta }) }),
            'mcp-env': ({ meta }) => validateMeta({ kind: 'mcp-env', meta: parseVaultMeta({ meta }) }),
        } }),
        assertFreeField: input => assertCredentialFreeField({ ...input, containsSecret: ({ text }) => redactSecrets({ input: text }) !== text }),
        credential: { normalize: normalizeCredentialToken, assert: assertCredentialToken, hint: credentialTokenHint,
            messages: CREDENTIAL_MESSAGES, limit: CREDENTIAL_TOKEN_LIMIT, InputError: CredentialInputError },
        settingsLink: '#/connect', reauthRequiredCode: 'OAUTH_INVALID_GRANT',
    };
}

function signInPorts({ ports, observer }: { ports: HostedMcpStorePorts; observer: ObserverPort }): HostedMcpSignInPorts {
    return {
        flow: oauthFlowOperations, oauthMessages: defaultOAuthMessages,
        discoveryPolicy: ({ guard }) => createIssuerBoundDiscoveryPolicy({}, { guard }),
        withCopy: ({ call }) => call(),
        errors: {
            oauth: input => new OAuthError(input),
            isOAuthError: (error): error is OAuthError => error instanceof OAuthError,
            validation: (message, field) => new ExternalMcpValidationError(message, field),
            isUnconfigured: error => error instanceof ExternalMcpSecretStoreUnconfiguredError,
            reauthRequired: ({ cause }) => new OAuthError({
                code: 'OAUTH_INVALID_GRANT', message: 'The connector requires sign-in.', operatorAction: 'Sign in again from Connectors.',
            }, { cause }),
        },
        store: {
            openPayload: (sealer, record) => openExternalMcpOAuthPayload({ ...ports, sealer }, record),
            sealPayload: (deps, identity, payload) => sealExternalMcpOAuthPayload({ deps: { ...ports, ...deps }, identity, payload }),
        },
        projections: { authMode: resolveExternalMcpAuthMode, oauthStatus: resolveExternalMcpOAuthStatus },
        aad: { format: formatAad },
        signInLink: ({ callbackUrl, serverId }) => new URL(connectorOAuthPath + '/start/' + encodeURIComponent(serverId) + '?signin=1', callbackUrl).href,
        registrationIdentity: { softwareId: 'io.github.ainsep.openmarketing', clientName: () => 'Open Marketing', sharedClientName: 'Open Marketing' },
        copy: {
            actions: { noProvider: 'Check the connector URL.', noClientId: 'Check the connector OAuth client.', chooseGrant: 'Check supported connector grants.',
                noRegistration: 'Check whether the authorization server supports registration.', restartDevice: 'Start connector sign-in again.', restartShared: 'Start connector sign-in again.' },
            noSupportedGrant: () => 'The connector does not advertise a supported OAuth grant.',
            noPublicOrigin: () => 'Open Studio to obtain the connector callback address.',
            sharedLocalOnly: 'Shared sign-in is unavailable.', sharedUnavailable: 'Shared sign-in is unavailable.', sharedOwnerOnly: 'The owner must sign in.',
        },
        log: { postConnectFailed: () => observer.observe({ operation: 'connector.post-connect', outcome: 'unavailable', correlationId: 'hosted-connectors', traceId: 'hosted-connectors' }) },
    };
}

function parseVaultMeta({ meta }: { meta: unknown }) {
    const value = boundedJsonSchema.parse(meta);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new VaultError({ code: 'invalid-meta' });
    return value;
}

/** Publish authenticated Jini rows to OM's existing federation runtime. */
export function bindHostedConnectorFederation({ hosted, federation, context }: {
    hosted: ReturnType<typeof bindHostedConnectors>;
    federation: Pick<import('../external-mcp.js').ExternalMcpSessions, 'reload' | 'close'>;
    context: import('@open-marketing/contracts').CallContext;
}) {
    const revisions = new Map<string, string>();
    let refreshing: Promise<void> | undefined;
    async function sync() {
        const rows = await hosted.repo.listByWorkspaceId(context.scope.workspaceId);
        const active = rows.filter(row => row.url && row.enabled && row.transport === 'streamable_http'
            && (row.authMode === 'none' || row.oauthStatus === 'connected'));
        const names = new Set(active.map(hostedConnectionId));
        for (const connectionId of revisions.keys()) {
            if (names.has(connectionId)) continue;
            await federation.close({ context, connectionId });
            revisions.delete(connectionId);
        }
        for (const row of active) {
            const connectionId = hostedConnectionId(row);
            const revision = createHash('sha256').update(JSON.stringify([row.createdAt, row.url])).digest('hex');
            if (revisions.get(connectionId) === revision) continue;
            await federation.reload({ context, connection: { connectionId, pluginId: null, revision,
                enabled: true, server: { type: 'streamable-http', url: row.url! } } });
            revisions.set(connectionId, revision);
        }
    }
    return {
        refresh(_required: Record<string, never>) {
            refreshing ??= sync().finally(() => { refreshing = undefined; });
            return refreshing;
        },
        async token({ connectionId }: { connectionId: string }) {
            const serverId = connectionId.slice('connector:'.length);
            const row = await hosted.repo.findByServerId({ workspaceId: context.scope.workspaceId, serverId });
            if (!row?.enabled) throw new Error('The connector was disconnected.');
            return row.authMode === 'oauth' ? hosted.oauth.tokenResolver.resolveAccessToken({ serverId }) : undefined;
        },
        discovered({ connectionId, names }: { connectionId: string; names: readonly string[] }) {
            return hosted.admit({ serverId: connectionId.slice('connector:'.length), names });
        },
    };
}
