import { pageFromOverfetch } from '@jini-ai/core/list-page';
import { z } from 'zod';
import { idSchema, setupCheckInputSchema, setupCheckOutputSchema, setupCheckTargetsSchema } from '@open-marketing/contracts';
import type { AccountBindingListPort } from '@open-marketing/workspaces';
import type { CallContext } from '@open-marketing/contracts';
import { scopedReadContext, serviceDefinition } from '../om-tools/service-definition.js';
import type { bindAgentPluginBackends } from './agent-plugin-backends.js';
import { toolOutputMaxBytes } from '../om-tool-schema.js';
import { localFailure } from './local-auth.js';

const capabilityId = 'setup.check.v1';
const checked = setupCheckInputSchema.extend({ pluginId: idSchema.describe('Plugin ID from a listed setup target.'),
    connectionId: idSchema.describe('Connection ID from the same setup target.'), accountId: idSchema.describe('Ad account ID from the same setup target.') });
const inputSchema = z.union([checked, z.strictObject({ cursor: idSchema.optional().describe('Cursor from the previous target list.') })]);
type Plugins = Pick<ReturnType<typeof bindAgentPluginBackends>, 'definitions' | 'invokeCapability'>;
type Dependencies = { repo: AccountBindingListPort; plugins?: Plugins };

async function listTargets({ repo, plugins, context, signal, cursor }: Dependencies & { context: CallContext; cursor?: string; signal?: AbortSignal }) {
    if (!plugins) return { ok: true as const, value: { items: [], hasMore: false } };
    const definitions = await plugins.definitions({ context });
    if (!definitions.ok) return definitions;
    const supported = new Map(definitions.value.flatMap(tool => {
        const source = tool.sourcePackage;
        return source && tool.typedCapability === capabilityId && !tool.unavailableReason ? [[source.id, source.name] as const] : [];
    }));
    if (supported.size === 0) return { ok: true as const, value: { items: [], hasMore: false } };
    const page = await repo.listAccountBindings({ context: scopedReadContext({ context }), query: { limit: 100, cursor } }, { signal });
    if (!page.ok) return page;
    return { ok: true as const, value: fitTargets({ page: page.value, supported }) };
}

type BindingPage = Extract<Awaited<ReturnType<AccountBindingListPort['listAccountBindings']>>, { ok: true }>['value'];

/** Use the binding cursor on the wire so callers can continue a page opened before an upgrade. */
function fitTargets({ page, supported }: { page: BindingPage; supported: ReadonlyMap<string, string> }) {
    const rows = page.items.flatMap(({ id, pluginId, connectionId, externalAccountId: accountId }) => {
        const label = pluginId && supported.get(pluginId);
        return pluginId && label ? [{ id, item: { pluginId, connectionId, accountId, label } }] : [];
    });
    const cursorBytes = Math.max(0, ...rows.map(row => Buffer.byteLength(JSON.stringify(row.id))),
        Buffer.byteLength(JSON.stringify(page.cursor)));
    const envelopeBytes = Buffer.byteLength('{"items":[],"hasMore":false,"cursor":}') + cursorBytes;
    const { items, nextCursor } = pageFromOverfetch({ rows, limit: rows.length, positionOf: row => [row.id] }, {
        maxBytes: toolOutputMaxBytes - envelopeBytes,
        measureRow: ({ item }) => Buffer.byteLength(JSON.stringify(item)) + 1,
    });
    const cursor = (nextCursor && items.at(-1)?.id) || page.cursor;
    return { items: items.map(row => row.item), hasMore: cursor !== null, ...(cursor ? { cursor } : {}) };
}

/** Discover bound setup targets locally. Invoke only the selected account's read capability. */
export function setupCheckTool(required: Dependencies) {
    return { ...serviceDefinition({ name: 'om_campaign_setup_check', policy: 'read', preservePrincipal: true, schema: inputSchema,
        outputSchema: z.union([setupCheckTargetsSchema, setupCheckOutputSchema]),
        capability: `Check whether a linked ad account is ready to launch.
Use when: The user wants to see incomplete ad account setup steps and how to fix them.
Don't use when: You want to edit or activate a campaign.
Arguments: Pass {} to list eligible linked accounts, {cursor} for the next page, or give pluginId, connectionId and accountId to check one account. Pass pageId if the account requires selecting a page.
Returns: Linked accounts, or a list of checks with status and fix. Any blocked or unknown check means readiness has not been established.
Side effects: Read-only. Does not send or spend.
Fails when: The selected plugin cannot run the check for the linked account (forbidden or unavailable)`,
        invoke: ({ context, value, signal }) => {
            if (!('pluginId' in value)) return listTargets({ ...required, context, signal, cursor: value.cursor });
            if (!required.plugins) return Promise.resolve(localFailure({ code: 'unavailable', message: 'Setup checks unavailable' }));
            const { pluginId, connectionId, accountId, pageId } = value;
            return required.plugins.invokeCapability({ context, pluginId, capabilityId, connection: { connectionId, accountId },
                input: pageId ? { pageId } : {} }, { signal });
        },
    }), search: { keywords: ['setup checklist', 'ad connection checks', 'ready to launch'], queries: ['Is my ad account ready to launch?'] } };
}
