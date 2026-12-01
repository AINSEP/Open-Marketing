import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { idSchema, parseBoundary } from '@open-marketing/contracts';
import type { CallContext, ClockPort, IdPort, ObserverPort } from '@open-marketing/contracts';
import { createWorkspaceService } from '@open-marketing/workspaces';
import type { WorkspaceRepoPort } from '@open-marketing/workspaces';
import { toolInputSchema } from '../om-tools.js';
import type { OmToolDefinition } from '../om-tools.js';
import type { bindAgentPluginBackends } from './agent-plugin-backends.js';
import { localFailure } from './local-auth.js';

const inputSchema = z.strictObject({ pluginId: idSchema, connectionId: idSchema, accountId: idSchema });
const discoverySchema = z.object({ accounts: z.array(z.object({ accountId: idSchema })).max(100), hasMore: z.boolean() });

/** Bind only a freshly discovered account in the boot owner's scope, after the ordinary write card.
 * The workspace service resolves and rechecks the local identity; no login or second approval.
 * @complexity One bounded plugin read (<=100 accounts), then scoped workspace service calls.
 */
export function bindAccountTool(required: { context: CallContext; repo: WorkspaceRepoPort & { rememberConnection(input: { scope: CallContext['scope']; connectionId: string }): Promise<void> }; clock: ClockPort; ids: IdPort;
    observer: ObserverPort; plugins?: Pick<ReturnType<typeof bindAgentPluginBackends>, 'definitions'> }): OmToolDefinition {
    const ownerId = required.context.scope.ownerId;
    const service = createWorkspaceService({ ...required, identity: { async verify({ session }) {
        return session.sessionId === ownerId ? { ok: true, value: { ownerId, sessionId: session.sessionId } }
            : localFailure({ code: 'unauthenticated', message: 'Local workspace identity unavailable' });
    } } }, { observer: required.observer });
    async function discovery(input: { context: CallContext; pluginId: string }) {
        const definitions = await required.plugins?.definitions({ context: input.context });
        if (!definitions) return localFailure<OmToolDefinition>({ code: 'unavailable', message: 'Plugin account discovery unavailable' });
        if (!definitions.ok) return definitions;
        const name = 'vendor_' + input.pluginId.replaceAll('-', '_') + '_accounts_discover';
        const [tool, duplicate] = definitions.value.filter(tool => tool.name === name);
        if (!tool || duplicate || tool.unavailableReason || !tool.connectionOnly || tool.effects.join() !== 'read')
            return localFailure<OmToolDefinition>({ code: 'forbidden', message: 'Admitted plugin account discovery required' });
        return { ok: true as const, value: tool };
    }
    return { name: 'om_account_bind', capability: 'Account binding', description: 'Bind a plugin account returned by its account discovery to this workspace.',
        effects: ['write'], policy: 'write', ownerOnly: true, revision: '1', inputSchema: toolInputSchema({ schema: inputSchema }),
        parse: input => parseBoundary({ schema: inputSchema, input: input.input }),
        async preflight(input) {
            const parsed = parseBoundary({ schema: inputSchema, input: input.input });
            if (!parsed.ok) return parsed;
            if (!isDeepStrictEqual(input.context.scope, required.context.scope))
                return localFailure({ code: 'forbidden', message: 'Local owner workspace required' });
            const tool = await discovery({ context: input.context, pluginId: parsed.value.pluginId });
            return tool.ok ? { ok: true, value: undefined } : tool;
        },
        async invoke(input) {
            const parsed = parseBoundary({ schema: inputSchema, input: input.input });
            if (!parsed.ok) return parsed;
            const context = input.context;
            if (!isDeepStrictEqual({ scope: context.scope, principal: context.principal },
                { scope: required.context.scope, principal: { kind: 'owner', ownerId } }))
                return localFailure({ code: 'forbidden', message: 'Local owner workspace required' });
            const value = parsed.value;
            const tool = await discovery({ context, pluginId: value.pluginId });
            if (!tool.ok) return tool;
            const discovered = await tool.value.invoke({ context, signal: input.signal, input: { connectionId: value.connectionId,
                accountId: null, operationId: required.ids.next({}), arguments: { accountId: value.accountId } } });
            if (!discovered.ok) return discovered;
            const accounts = parseBoundary({ schema: discoverySchema, input: discovered.value });
            if (!accounts.ok) return accounts;
            if (!accounts.value.accounts.some(account => account.accountId === value.accountId))
                return localFailure({ code: 'forbidden', message: 'Account was not returned by plugin discovery' });
            const resolved = await service.resolveContext({ session: { sessionId: ownerId }, workspaceId: context.scope.workspaceId }, { signal: input.signal });
            if (!resolved.ok) return resolved;
            // Discovery above just used this connection in the owner's scope, which proves it belongs here.
            await required.repo.rememberConnection({ scope: resolved.value.scope, connectionId: value.connectionId });
            return service.bindAccount({ context: resolved.value, binding: { id: required.ids.next({}), scope: resolved.value.scope,
                connectionId: value.connectionId, externalAccountId: value.accountId, pluginId: value.pluginId } }, { signal: input.signal });
        } };
}
