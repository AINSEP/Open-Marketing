import type { CallContext, ClockPort, ConnectorGrant, Outcome } from '@open-marketing/contracts';
import type { ConfirmationExchangePort } from '@open-marketing/safety';
import { localFailure } from '../composition/local-auth.js';
import { federatedToolPrefix, hostedConnectionId } from '../connector-tool-name.js';
import type { StoredToolOperation } from '../om-tool-types.js';
import { operationKey } from './dispatch-operation.js';

type ConnectorInput = { context: CallContext; connectors: readonly { id: string; title: string }[] };
export interface ConnectorGrants {
    list(input: ConnectorInput): Promise<Outcome<ConnectorGrant[]>>;
    revoke(input: ConnectorInput & { operationId: string }): Promise<Outcome<{ revoked: true }>>;
}

/** Project the same bounded records the dispatcher uses to find reusable approvals. */
export function bindConnectorGrants(required: {
    operations: ReadonlyMap<string, StoredToolOperation>;
    confirmations: ConfirmationExchangePort;
    clock: ClockPort;
    admitted(input: { context: CallContext }): Outcome<void>;
}): ConnectorGrants {
    function owner(input: ConnectorInput): Outcome<void> {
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

function connectorPrefixes(input: ConnectorInput): ReadonlyMap<string, string> {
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
