import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { idSchema, parseBoundary } from '@open-marketing/contracts';
import type { CallContext, ClockPort, IdPort, ObserverPort } from '@open-marketing/contracts';
import { createWorkspaceService } from '@open-marketing/workspaces';
import type { AccountBindingLookupPort, WorkspaceRepoPort } from '@open-marketing/workspaces';
import { toolInputSchema } from '../om-tool-schema.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import type { bindAgentPluginBackends } from './agent-plugin-backends.js';
import { localFailure } from './local-auth.js';

const inputSchema = z.strictObject({ pluginId: idSchema.describe('Plugin ID of the connected provider.'), connectionId: idSchema.describe('Saved connection ID from integration discovery.'), accountId: idSchema.describe('External account ID returned by that connection’s account discovery.') });
const discoverySchema = z.object({ accounts: z.array(z.object({ accountId: idSchema, loginAccountId: idSchema.optional() })).max(100), hasMore: z.boolean() });

/** Use only the plugin's admitted connection-only read. Never infer names from account IDs. */
export function accountDiscoveryDefinition({ definitions, pluginId }: { definitions: readonly OmToolDefinition[]; pluginId: string }) {
    const name = 'vendor_' + pluginId.replaceAll('-', '_') + '_accounts_discover';
    const [tool, duplicate] = definitions.filter(item => item.name === name);
    return tool && !duplicate && !tool.unavailableReason && tool.connectionOnly && tool.effects.join() === 'read' ? tool : undefined;
}

/** Bind only a freshly discovered account in the boot owner's authenticated scope.
 * The workspace service resolves and rechecks the local identity; no login or second approval.
 * @complexity One bounded plugin read (<=100 accounts), then scoped workspace service calls.
 */
export function bindAccountTool(required: { context: CallContext; repo: WorkspaceRepoPort & AccountBindingLookupPort & { rememberConnection(input: { scope: CallContext['scope']; connectionId: string }): Promise<void> }; clock: ClockPort; ids: IdPort;
    observer: ObserverPort; plugins?: Pick<ReturnType<typeof bindAgentPluginBackends>, 'definitions'> }): OmToolDefinition {
    const ownerId = required.context.scope.ownerId;
    const service = createWorkspaceService({ ...required, identity: { async verify({ session }) {
        return session.sessionId === ownerId ? { ok: true, value: { ownerId, sessionId: session.sessionId } }
            : localFailure({ code: 'unauthenticated', message: 'Local workspace identity unavailable' });
    } } }, { observer: required.observer });
    async function discovery(input: { context: CallContext; input: unknown }) {
        const selection = parseBoundary({ schema: inputSchema, input: input.input });
        if (!selection.ok) return selection;
        if (!isDeepStrictEqual(input.context.scope, required.context.scope)) return localFailure<never>({ code: 'forbidden', message: 'Local owner workspace required' });
        const definitions = await required.plugins?.definitions({ context: input.context });
        if (!definitions) return localFailure<never>({ code: 'unavailable', message: 'Plugin account discovery unavailable' });
        if (!definitions.ok) return definitions;
        const tool = accountDiscoveryDefinition({ definitions: definitions.value, pluginId: selection.value.pluginId });
        if (!tool) return localFailure<never>({ code: 'forbidden', message: 'Admitted plugin account discovery required' });
        return { ok: true as const, value: { tool, selection: selection.value } };
    }
    async function existing(input: z.infer<typeof inputSchema> & { context: CallContext; signal?: AbortSignal }) {
        const result = await required.repo.find({ context: input.context, pluginId: input.pluginId, externalAccountId: input.accountId }, { signal: input.signal });
        if (result.ok && result.value && result.value.connectionId !== input.connectionId)
            return localFailure<never>({ code: 'conflict', message: 'Account is linked through a different connection' });
        return result;
    }
    async function bindDiscovered({ context, signal, id, loginAccountId, ...value }: Parameters<typeof existing>[0] & { id: string; loginAccountId?: string }) {
        // Discovery used this connection in the owner's scope, which proves it belongs here.
        await required.repo.rememberConnection({ scope: context.scope, connectionId: value.connectionId });
        const bound = await service.bindAccount({ context, binding: { id, scope: context.scope,
            connectionId: value.connectionId, externalAccountId: value.accountId, pluginId: value.pluginId,
            ...(loginAccountId === undefined ? {} : { loginAccountId }) } }, { signal });
        if (bound.ok || bound.error.code !== 'conflict') return bound;
        const settled = await existing({ ...value, context, signal });
        return settled.ok && !settled.value ? bound : settled;
    }
    /** An unchanged link is returned as is; a changed manager account is saved onto the same link. */
    async function linkListed({ loginAccountId, ...lookup }: Parameters<typeof existing>[0] & { loginAccountId?: string }) {
        const found = await existing(lookup);
        if (!found.ok || (found.value && found.value.loginAccountId === loginAccountId)) return found;
        return bindDiscovered({ ...lookup, id: found.value?.id ?? required.ids.next({}), loginAccountId });
    }
    return { name: 'om_account_bind', capability: 'Account binding', description: `Link an account discovered through a saved integration to this workspace.
Use when: You have already connected the provider and want this workspace to use a specific discovered account.
Don't use when: You only want to check which connection is already linked — use om_account_binding_get instead.
Arguments: Pass the plugin and connection IDs from the saved integration and the accountId returned by its account discovery.
Returns: The saved binding with connectionId and externalAccountId. Use them to scope a later platform call.
Side effects: Records a local account binding. It does not sign in to an account or change its platform settings.
Fails when: Discovery did not verify the account or workspace access (forbidden), or it is already linked through another connection (conflict).`,
        effects: ['write'], policy: 'write', revision: '2', inputSchema: toolInputSchema({ schema: inputSchema }),
        parse: input => parseBoundary({ schema: inputSchema, input: input.input }),
        async preflight(input) {
            const tool = await discovery(input);
            return tool.ok ? { ok: true, value: undefined } : tool;
        },
        async invoke(input) {
            const context = input.context;
            if (context.principal.kind === 'service' || (context.principal.kind === 'owner' && context.principal.ownerId !== ownerId))
                return localFailure({ code: 'forbidden', message: 'Local owner workspace required' });
            const discoveryTool = await discovery(input);
            if (!discoveryTool.ok) return discoveryTool;
            const { tool, selection: value } = discoveryTool.value;
            const discovered = await tool.invoke({ context, signal: input.signal, input: { connectionId: value.connectionId,
                accountId: null, operationId: required.ids.next({}), arguments: { accountId: value.accountId } } });
            if (!discovered.ok) return discovered;
            const accounts = parseBoundary({ schema: discoverySchema, input: discovered.value });
            if (!accounts.ok) return accounts;
            const listed = accounts.value.accounts.find(account => account.accountId === value.accountId);
            if (!listed)
                return localFailure({ code: 'forbidden', message: 'Account was not returned by plugin discovery' });
            const resolved = await service.resolveContext({ session: { sessionId: ownerId }, workspaceId: context.scope.workspaceId }, { signal: input.signal });
            if (!resolved.ok) return resolved;
            return linkListed({ ...value, context: resolved.value, signal: input.signal, loginAccountId: listed.loginAccountId });
        },
        search: { keywords: ['link account', 'account binding', 'connect workspace', 'social business account'],
            queries: ['Can you link this ad account to my workspace?', 'Use that connected account in this workspace.'] },
    };
}
