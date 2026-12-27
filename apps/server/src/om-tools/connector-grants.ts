import { connectorGrantListSchema, connectorGrantRequestSchema, connectorGrantRevokedSchema, type CallContext, type ClockPort, type ConnectorGrant, type Outcome } from '@open-marketing/contracts';
import { z } from 'zod';
import type { ConfirmationExchangePort } from '@open-marketing/safety';
import { localFailure } from '../composition/local-auth.js';
import { federatedToolPrefix, hostedConnectionId } from '../connector-tool-name.js';
import type { ConnectorGrantInput, ConnectorGrantTarget, ConnectorGrants, OmToolDefinition, StoredToolOperation } from '../om-tool-types.js';
import { operationKey } from './dispatch-operation.js';
import { serviceDefinition } from './service-definition.js';

export type ConnectorGrantInstaller = { list(): Promise<readonly ConnectorGrantTarget[]> };

export function connectorGrantDefinitions({ grants, installer }: { grants?: ConnectorGrants; installer?: ConnectorGrantInstaller }): OmToolDefinition[] {
    if (!grants || !installer) return [];
    return [
        { ...serviceDefinition({ name: 'om_connector_grants_list', schema: z.strictObject({}), policy: 'read', ownerOnly: true,
            capability: `List retained connector approvals.
Use when: The owner asks what approvals a connector can still reuse.
Don't use when: You want to see connected apps instead of their approvals.
Arguments: None. In chat, the owner sends om om_connector_grants_list {} as the whole message.
Returns: The connector, tool, expiration and operationId for each active retained approval.
Side effects: None; read-only.
Fails when: Owner authority is missing (forbidden) or the connector store is unavailable (unavailable)`,
            outputSchema: connectorGrantListSchema, invoke: async ({ context }) => grants.list({ context, connectors: await installer.list() }) }), requiresOwnerIntent: true },
        { ...serviceDefinition({ name: 'om_connector_grant_revoke', schema: connectorGrantRequestSchema, policy: 'write', ownerOnly: true,
            capability: `Withdraw a retained connector approval.
Use when: The owner asks to revoke the reusable approval for one connector tool.
Don't use when: The owner wants to disconnect the entire app.
Arguments: Use operationId from om_connector_grants_list. In chat, the owner sends om om_connector_grant_revoke followed by the exact JSON arguments as the whole message.
Returns: A revocation receipt.
Side effects: Prevents future reuse of that approval.
Fails when: Owner authority is missing or the grant is outside the workspace (forbidden)`,
            outputSchema: connectorGrantRevokedSchema, invoke: async ({ context, value }) => grants.revoke({ context, ...value, connectors: await installer.list() }) }),
            requiresOwnerIntent: true, ownerAssistantWrite: true },
    ];
}

/** Project the same bounded records the dispatcher uses to find reusable approvals. */
export function bindConnectorGrants(required: {
    operations: ReadonlyMap<string, StoredToolOperation>;
    confirmations: ConfirmationExchangePort;
    clock: ClockPort;
    admitted(input: { context: CallContext }): Outcome<void>;
}): ConnectorGrants {
    function owner(input: ConnectorGrantInput): Outcome<void> {
        if (input.context.principal.kind !== 'owner' || input.context.principal.ownerId !== input.context.scope.ownerId)
            return localFailure({ code: 'forbidden', message: 'Connector grants require owner authority' });
        return required.admitted(input);
    }
    return {
        async list(input) {
            const authority = owner(input);
            if (!authority.ok) return authority;
            const connectors = connectorPrefixes(input);
            const grants: ConnectorGrant[] = [];
            for (const operation of required.operations.values()) {
                const grant = asConnectorGrant({ ...input, connectors, operation });
                if (!grant || grant.expiresAt <= required.clock.now({})) continue;
                const stored = await required.confirmations.get({ context: input.context, cardId: operation.approvalId!, includeDecision: true });
                if (!stored.ok) return stored;
                if (stored.value?.decision === 'approved' && stored.value.expiresAt > required.clock.now({})) grants.push(grant);
            }
            return { ok: true, value: grants };
        },
        async revoke(input) {
            const authority = owner(input);
            if (!authority.ok) return authority;
            const operation = required.operations.get(operationKey(input));
            if (!operation || !asConnectorGrant({ ...input, connectors: connectorPrefixes(input), operation }))
                return localFailure({ code: 'forbidden', message: 'Connector grant unavailable in owner scope' });
            // Keep the decision readable for chat. The confirmation exchange checks expiry on every reuse.
            const revoked = await required.confirmations.revoke({ context: input.context, cardId: operation.approvalId!, retainDecision: true });
            return revoked.ok ? { ok: true, value: { revoked: true } } : revoked;
        },
    };
}

function connectorPrefixes(input: ConnectorGrantInput): ReadonlyMap<string, string> {
    return new Map(input.connectors.map(connector => [
        federatedToolPrefix({ connectionId: hostedConnectionId({ serverId: connector.id }) }), connector.title,
    ]));
}

function asConnectorGrant({ context, connectors, operation }: {
    context: CallContext; connectors: ReadonlyMap<string, string>; operation: StoredToolOperation;
}): ConnectorGrant | undefined {
    const scope = operation.context.scope;
    if (scope.ownerId !== context.scope.ownerId || scope.workspaceId !== context.scope.workspaceId) return;
    const { approvalId, grantChoice: choice, state, call, expiresAt } = operation;
    if (state.status !== 'completed' || !approvalId || (choice !== 'allow_chat' && choice !== 'always_allow')) return;
    const prefix = /^mcp_[0-9a-f]{16}_/.exec(call.name)?.[0];
    const connector = prefix && connectors.get(prefix);
    if (prefix && connector !== undefined)
        return { connector, tool: call.name.slice(prefix.length), choice, expiresAt, operationId: call.operationId };
}
