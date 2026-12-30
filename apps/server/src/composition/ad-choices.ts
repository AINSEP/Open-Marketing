import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { adChoicesOutputSchema, idSchema, parseBoundary } from '@open-marketing/contracts';
import type { CallContext, IdPort, Outcome } from '@open-marketing/contracts';
import { serviceDefinition } from '../om-tools/service-definition.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { accountDiscoveryDefinition } from './account-binding.js';
import type { bindAgentPluginBackends } from './agent-plugin-backends.js';
import { localFailure } from './local-auth.js';

const inputSchema = z.strictObject({
    pluginId: idSchema.describe('Plugin ID of the connected provider.'),
    connectionId: idSchema.describe('Saved connection ID from integration discovery.'),
    accountId: idSchema.nullable().describe('Ad account ID. For kind account: null to list all, or an ID to check that one account.'),
    kind: z.enum(['account', 'audience', 'campaign']).describe('Which names to list: ad accounts, or one account\'s audiences or campaigns.'),
});
const accountsSchema = z.object({ accounts: z.array(z.object({ accountId: idSchema, label: z.string().optional() })).max(100), hasMore: z.boolean() });

type Plugins = Pick<ReturnType<typeof bindAgentPluginBackends>, 'definitions' | 'invokeCapability'>;
type Selection = z.infer<typeof inputSchema>;
type Lookup = { context: CallContext; value: Selection; signal?: AbortSignal };
type Required = { context: CallContext; ids: IdPort; plugins?: Plugins };
type Choices = z.infer<typeof adChoicesOutputSchema>;

/** Names to pick from instead of typing platform IDs. It only reads; nothing is saved or linked.
 * @complexity One bounded plugin read of at most 100 rows.
 */
export function adChoicesTool(required: Required): OmToolDefinition {
    return { ...serviceDefinition({ name: 'om_ad_choices', policy: 'read', preservePrincipal: true, schema: inputSchema, outputSchema: adChoicesOutputSchema,
        capability: `List the names and IDs of a connected ad platform's accounts, audiences or campaigns.
Use when: You need an ad account, audience or campaign ID and only know its name.
Don't use when: You want campaign numbers — use om_measure_results instead.
Arguments: Pass the plugin and connection IDs of the saved integration and the kind of list. For audiences and campaigns also pass the accountId; for accounts pass null, or one accountId to check that this sign-in can use it (empty items means it cannot).
Returns: items with id and label, at most 100. hasMore true means the list is shortened, so an ID may exist that is not listed.
Side effects: None; read-only.
Fails when: An account ID is missing for audiences or campaigns (invalid_input), the account is not linked to this workspace or the plugin has no such list (forbidden), or the platform cannot be read (unavailable)`,
        invoke: ({ context, value, signal }) => listChoices({ ...required, lookup: { context, value, signal } }) }),
        search: { keywords: ['ad account names', 'audience list', 'campaign list', 'find campaign ID'],
            queries: ['Which ad accounts can I pick?', 'What are my audiences called?'] } };
}

function listChoices(required: Required & { lookup: Lookup }): Promise<Outcome<Choices>> {
    const { context, value, signal } = required.lookup;
    const plugins = required.plugins;
    if (!isDeepStrictEqual(context.scope, required.context.scope)) return Promise.resolve(localFailure({ code: 'forbidden', message: 'Local owner workspace required' }));
    if (!plugins) return Promise.resolve(localFailure({ code: 'unavailable', message: 'Ad platform lists are unavailable' }));
    if (value.kind === 'account') return listAccounts({ ...required, plugins });
    if (value.accountId === null) return Promise.resolve(localFailure({ code: 'invalid_input',
        message: 'accountId is required to list audiences or campaigns. List with kind "account" to find it.' }));
    return plugins.invokeCapability({ context, pluginId: value.pluginId, capabilityId: 'ad.choices.list.v1',
        connection: { connectionId: value.connectionId, accountId: value.accountId }, input: { kind: value.kind } }, { signal });
}

/** Before an account is chosen there is none to bind, so this uses the plugin's connection-only account discovery. */
async function listAccounts(required: Required & { plugins: Plugins; lookup: Lookup }): Promise<Outcome<Choices>> {
    const { context, value, signal } = required.lookup;
    const definitions = await required.plugins.definitions({ context });
    if (!definitions.ok) return definitions;
    const tool = accountDiscoveryDefinition({ definitions: definitions.value, pluginId: value.pluginId });
    if (!tool) return localFailure({ code: 'unavailable', message: 'This plugin cannot list ad accounts' });
    const discovered = await tool.invoke({ context, signal, input: { connectionId: value.connectionId, accountId: null,
        operationId: required.ids.next({}), arguments: value.accountId === null ? {} : { accountId: value.accountId } } });
    if (!discovered.ok) return discovered;
    const found = parseBoundary({ schema: accountsSchema, input: discovered.value });
    if (!found.ok) return found;
    return { ok: true, value: { items: found.value.accounts.map(account => ({ id: account.accountId, label: (account.label || account.accountId).slice(0, 500) })),
        hasMore: found.value.hasMore } };
}
