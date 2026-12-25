import { z } from 'zod';
import { idSchema, setupCheckInputSchema, setupCheckOutputSchema, setupCheckTargetsSchema } from '@open-marketing/contracts';
import type { AccountBindingListPort } from '@open-marketing/workspaces';
import type { CallContext } from '@open-marketing/contracts';
import { scopedReadContext, serviceDefinition } from '../om-tools/service-definition.js';
import type { bindAgentPluginBackends } from './agent-plugin-backends.js';
import { localFailure } from './local-auth.js';

const capabilityId = 'setup.check.v1';
const checked = setupCheckInputSchema.extend({ pluginId: idSchema, connectionId: idSchema, accountId: idSchema });
const inputSchema = z.union([checked, z.strictObject({})]);
type Plugins = Pick<ReturnType<typeof bindAgentPluginBackends>, 'definitions' | 'invokeCapability'>;
type Dependencies = { repo: AccountBindingListPort; plugins?: Plugins };

async function listTargets({ repo, plugins, context, signal }: Dependencies & { context: CallContext; signal?: AbortSignal }) {
    if (!plugins) return { ok: true as const, value: { items: [], hasMore: false } };
    const definitions = await plugins.definitions({ context });
    if (!definitions.ok) return definitions;
    const supported = new Map(definitions.value.flatMap(tool => {
        const source = tool.sourcePackage;
        return source && tool.typedCapability === capabilityId && !tool.unavailableReason ? [[source.id, source.name] as const] : [];
    }));
    if (supported.size === 0) return { ok: true as const, value: { items: [], hasMore: false } };
    const page = await repo.listAccountBindings({ context: scopedReadContext({ context }), query: { limit: 100 } }, { signal });
    if (!page.ok) return page;
    const items = page.value.items.flatMap(({ pluginId, connectionId, externalAccountId: accountId }) => {
        const label = pluginId && supported.get(pluginId);
        return pluginId && label ? [{ pluginId, connectionId, accountId, label }] : [];
    });
    return { ok: true as const, value: { items, hasMore: page.value.cursor !== null } };
}

/** Discover bound setup targets locally. Invoke only the selected account's read capability. */
export function setupCheckTool(required: Dependencies) {
    return { ...serviceDefinition({ name: 'om_campaign_setup_check', policy: 'read', preservePrincipal: true, schema: inputSchema,
        outputSchema: z.union([setupCheckTargetsSchema, setupCheckOutputSchema]),
        capability: `Check whether a linked ad account is ready to launch.
Use when: The user wants to see incomplete ad account setup steps and how to fix them.
Don't use when: You want to edit or activate a campaign.
Arguments: Pass {} to list eligible linked accounts, or give pluginId, connectionId and accountId to check one account. Pass pageId if the account requires selecting a page.
Returns: Linked accounts, or a list of checks with status and fix. Any blocked or unknown check means readiness has not been established.
Side effects: Read-only. Does not send or spend.
Fails when: The selected plugin cannot run the check for the linked account (forbidden or unavailable)`,
        invoke: ({ context, value, signal }) => {
            if (!('pluginId' in value)) return listTargets({ ...required, context, signal });
            if (!required.plugins) return Promise.resolve(localFailure({ code: 'unavailable', message: 'Setup checks unavailable' }));
            const { pluginId, connectionId, accountId, pageId } = value;
            return required.plugins.invokeCapability({ context, pluginId, capabilityId, connection: { connectionId, accountId },
                input: pageId ? { pageId } : {} }, { signal });
        },
    }), search: { keywords: ['setup checklist', 'ad connection checks', 'ready to launch'], queries: ['Is my ad account ready to launch?'] } };
}
