import { z } from 'zod';
import { idSchema, parseBoundary, type CallContext, type CallOptions, type IdPort } from '@open-marketing/contracts';
import type { AccountBindingListPort, AccountBindingLookupPort } from '@open-marketing/workspaces';
import type { bindAgentPluginBackends } from './agent-plugin-backends.js';
import { accountDiscoveryDefinition } from './account-binding.js';

type Host = Pick<ReturnType<typeof bindAgentPluginBackends>, 'definitions'>;
const label = z.string().trim().min(1).max(256);
const discoveredAccounts = z.object({ accounts: z.array(z.object({ accountId: idSchema, label })).max(100), hasMore: z.boolean() });
const none = { ok: true as const, value: { account: null } };

/** One current bound account, confirmed by an admitted read; ambiguous or unavailable leaves the form alone. */
export function bindReportingAccount({ bindings, host, ids }: { bindings: AccountBindingListPort; host?: Host; ids: IdPort }) {
    return async ({ context }: { context: CallContext }, options?: CallOptions) => {
        const bound = await bindings.listAccountBindings({ context, query: { limit: 2 } }, options);
        if (!bound.ok) return bound;
        const [account] = bound.value.items;
        if (bound.value.items.length !== 1 || bound.value.cursor || !account.pluginId || !host) return none;
        return confirmed({ context, host, ids, pluginId: account.pluginId, accountId: account.externalAccountId,
            connectionId: account.connectionId }, options);
    };
}
/** Resolve a review label through the existing scoped account discovery. */
export function bindAccountLabel({ bindings, host, ids }: { bindings: Pick<AccountBindingLookupPort, 'find'>; host?: Host; ids: IdPort }) {
    return async ({ context, accountId }: { context: CallContext; accountId: string }, optional?: CallOptions) => {
        if (!host) return { ok: true as const, value: accountId };
        const binding = await bindings.find({ context, externalAccountId: accountId }, optional);
        if (!binding.ok) return binding;
        if (!binding.value?.pluginId) return { ok: true as const, value: accountId };
        const result = await confirmed({ context, host, ids, accountId, pluginId: binding.value.pluginId, connectionId: binding.value.connectionId }, optional);
        return result.ok ? { ok: true as const, value: result.value.account?.label ?? accountId } : result;
    };
}

async function confirmed(input: { context: CallContext; host: Host; ids: IdPort; pluginId: string; accountId: string; connectionId: string }, options?: CallOptions) {
    const { context, pluginId, connectionId, accountId } = input;
    const defs = await input.host.definitions({ context });
    if (!defs.ok) return defs;
    const tool = accountDiscoveryDefinition({ definitions: defs.value, pluginId });
    if (!tool) return none;
    const response = await tool.invoke({ context, signal: options?.signal,
        input: { connectionId, accountId: null, operationId: input.ids.next({}), arguments: { accountId } } });
    if (!response.ok) return response;
    const parsed = parseBoundary({ schema: discoveredAccounts, input: response.value });
    if (!parsed.ok) return parsed;
    const [found] = parsed.value.accounts;
    if (parsed.value.hasMore || parsed.value.accounts.length !== 1 || found.accountId !== accountId) return none;
    return { ok: true as const, value: { account: { pluginId, connectionId, accountId, label: found.label } } };
}
