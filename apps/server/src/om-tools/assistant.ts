import { conversationMoveSchema, conversationDispositionSchema, assistantSettingsSchema, conversationNavigationSchema, idSchema, pageQuerySchema, parseBoundary, type CallContext, type Outcome } from '@open-marketing/contracts';
import { fitsToolOutput, resourceId, toolOutputMaxBytes } from '../om-tool-schema.js';
import { z } from 'zod';
import type { OwnerServices } from '../inbound/owner.js';
import { routes } from '../cli/http.js';
import { localFailure } from '../composition/local-auth.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition, workspaceItemReview } from './service-definition.js';

export function assistantReadDefinitions({ services }: { services: OwnerServices }) {
    return [
        { ...serviceDefinition({ name: 'om_assistant_settings_get', capability: 'Show your selected assistant and the runtimes available. Pass refresh: true to detect runtimes again', schema: z.strictObject({ refresh: z.boolean().optional() }), policy: 'read', ownerRoute: 'assistantSettings', outputSchema: routes.assistantSettings.schema,
            invoke: async ({ context, value }) => services.conversations?.settings({ context, ...value }) ?? localFailure({ message: 'Assistant settings unavailable' }) }),
            search: { keywords: ['assistant model', 'available runtimes', 'which assistant'],
                queries: ['What assistant am I using?', 'Can you check which runtimes are installed now?'] } },
        { ...serviceDefinition({ name: 'om_assistant_cli_launches', capability: 'Show recent assistant command-line launches. Entries are redacted, newest first and restricted to the calling run when bound',
            schema: z.strictObject({}), policy: 'read', ownerRoute: 'cliLaunches', preservePrincipal: true,
            invoke: async ({ context }) => {
                const outcome = await services.conversations?.cliLaunches?.({ context }) ?? localFailure({ message: 'CLI launch evidence unavailable.' });
                const runId = context.principal.kind === 'agent' ? context.principal.runId : context.runId;
                return launchEvidence({ outcome, runId, owner: context.principal.kind === 'owner' });
            } }),
            search: { keywords: ['CLI log', 'assistant launched', 'debug'],
                queries: ['Which CLI was started for this chat?', 'Show me the recent assistant launches.'] } },
        { ...serviceDefinition({ name: 'om_conversations_list', capability: 'Find past chats by searching their history', schema: pageQuerySchema.extend({ query: z.string().trim().max(200).optional(), disposition: conversationDispositionSchema.optional(), limit: z.number().int().min(1).max(10) }), policy: 'read', ownerRoute: 'conversations', outputSchema: routes.conversations.schema,
            invoke: async ({ context, value: query }) => services.conversations?.list({ context, query }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
            search: { keywords: ['old chats', 'search history', 'find conversation'],
                queries: ['Find my old chat about summer ads.', 'Where\'s the conversation about the fall launch?'] } },
        { ...serviceDefinition({ name: 'om_conversations_get', capability: 'Read the messages in one saved chat. Reduce the limit if the response exceeds 64 KiB', schema: pageQuerySchema.extend({ id: resourceId, limit: z.number().int().min(1).max(5) }), policy: 'read', ownerRoute: 'conversation', outputSchema: routes.conversation.schema,
            invoke: async ({ context, value: { id: conversationId, ...query } }) => services.conversations?.read({ context, conversationId, query }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
            search: { keywords: ['open history', 'read past messages', 'chat transcript'],
                queries: ['What did we say in that chat?', 'Can you read back the older messages?'] } },
    ];
}

function launchEvidence({ outcome, runId, owner }: { outcome: Outcome<z.infer<typeof routes.cliLaunches.schema>>; runId?: string; owner: boolean }) {
    if (!outcome.ok) return outcome;
    const parsed = parseBoundary({ schema: routes.cliLaunches.schema, input: outcome.value });
    if (!parsed.ok) return parsed;
    const scoped = parsed.value.filter(launch => runId ? launch.runId === runId : owner).reverse();
    const launches: typeof parsed.value = [];
    let bytes = 1;
    for (const launch of scoped) {
        bytes += Buffer.byteLength(JSON.stringify(launch)) + 1;
        if (bytes > toolOutputMaxBytes) break;
        launches.push(launch);
    }
    return scoped.length && !launches.length ? localFailure({ code: 'limit_exceeded', message: 'CLI launch exceeds the tool output bound' }) : { ok: true as const, value: launches };
}

export function ownerSettingsDefinition(required: { services: OwnerServices }): OmToolDefinition {
    return { ...serviceDefinition({ name: 'om_assistant_settings_set', capability: 'Change the selected assistant. Pass ifUnset: true to save only if no assistant is selected',
        schema: assistantSettingsSchema.safeExtend({ ifUnset: z.boolean().optional() }),
        policy: 'write', sideEffects: 'local-preference', ownerRoute: 'setAssistantSettings',
        // Keep the saved selection in the receipt even when the inventory needs a separate read.
        outputSchema: routes.setAssistantSettings.schema.transform(value => fitsToolOutput({ value }) ? value
            : { settings: value.settings, ready: value.ready, status: value.status }),
        invoke: async ({ context, value: { ifUnset, ...settings } }) => required.services.conversations?.setSettings({ context, settings, ifUnset }) ?? localFailure({ message: 'Assistant settings unavailable' }) }),
        search: { keywords: ['switch assistant', 'choose model', 'settings'],
            queries: ['Can you change my assistant selection?', 'Use this assistant for my next chat.'] } };
}

export function assistantDefinitions({ services }: { services: OwnerServices }) {
    return [
        { ...serviceDefinition({ name: 'om_conversation_rename', capability: 'Rename conversation', policy: 'write', schema: z.strictObject({ conversationId: idSchema, title: z.string().trim().min(1).max(200) }), ownerRoute: 'renameConversation', outputSchema: routes.renameConversation.schema,
            invoke: async ({ context, value }) => services.conversations?.rename({ context, ...value }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
            search: { keywords: ['change chat title', 'rename thread'],
                queries: ['Can you call this chat Spring Launch?', 'Rename this conversation to Budget Review.'] } },
        { ...serviceDefinition({ name: 'om_conversations_create', capability: 'Start a new chat in Studio. Attached Studio opens it at turn end', policy: 'write', schema: z.strictObject({}), ownerRoute: 'createConversation',
            invoke: async ({ context }) => {
                const created = await services.conversations?.create({ context }) ?? localFailure({ message: 'Conversation storage unavailable' });
                if (!created.ok || !context.runId) return created;
                return { ok: true, value: { ...created.value, ...conversationNavigation({ conversationId: created.value.conversationId }) } };
            } }),
            search: { keywords: ['new conversation', 'fresh chat', 'start over'],
                queries: ['Start a fresh chat for this campaign.', 'Can you open a new conversation for me?'] } },
        { ...serviceDefinition({ name: 'om_conversations_open', capability: 'Open an existing chat in Studio. Attached Studio opens it at turn end', policy: 'write', sideEffects: 'local', schema: conversationNavigationSchema.pick({ conversationId: true }),
            invoke: async ({ context, value }) => {
                if (!services.conversations) return localFailure({ message: 'Conversation storage unavailable' });
                const found = await services.conversations.store({ context }).get({ id: value.conversationId });
                return found ? { ok: true, value: conversationNavigation(value) } : localFailure({ code: 'forbidden', message: 'Conversation unavailable in owner scope' });
            } }),
            search: { keywords: ['switch chat', 'show old conversation', 'navigate'],
                queries: ['Can you take me back to that chat?', 'Open the spring campaign conversation.'] } },
        { ...serviceDefinition({ name: 'om_conversation_move', capability: 'Archive or restore an owner-scoped conversation', policy: 'write',
            schema: conversationMoveSchema, ownerRoute: 'moveConversation', outputSchema: routes.moveConversation.schema,
            invoke: async ({ context, value }) => services.conversations?.move?.({ context, ...value }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
            search: { keywords: ['archive chat', 'restore conversation'],
                queries: ['Archive this old conversation.', 'Can you bring that chat back from the archive?'] } },
        { ...serviceDefinition({ name: 'om_conversations_delete', capability: 'Move a scoped conversation to Trash after its active run stops', policy: 'destructive',
            schema: z.strictObject({ conversationId: resourceId }), ownerRoute: 'deleteConversation', outputSchema: routes.deleteConversation.schema,
            async prepareReview({ context, value }) {
                const found = await services.conversations?.store({ context }).get({ id: value.conversationId });
                return found ? workspaceItemReview({ title: 'Delete this conversation?', name: found.title ?? 'New chat', kind: 'Conversation' })
                    : localFailure({ code: 'forbidden', message: 'Conversation unavailable in owner scope' });
            },
            invoke: async ({ context, value }) => services.conversations?.delete({ context, ...value }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
            search: { keywords: ['trash chat', 'remove conversation'],
                queries: ['Can you move this conversation to Trash?', 'Delete my old test chat.'] } },
    ];
}

function conversationNavigation({ conversationId }: { conversationId: string }) {
    return { navigation: conversationNavigationSchema.parse({ kind: 'open-conversation', conversationId }) };
}

const run = z.strictObject({ runId: idSchema });
export const runCancelToolName = 'om_runs_cancel';

/** A standalone owner may stop a scoped run immediately. Run-bound callers use write approval. */
export function runCancelDefinition({ services, context }: { services: OwnerServices; context: CallContext }): OmToolDefinition {
    const directOwner = context.principal.kind === 'owner' && context.runId === undefined;
    const definition = { ...serviceDefinition({ name: runCancelToolName, sideEffects: 'local', capability: 'Stop an assistant run. Cancelling your own run may end this turn before a result returns',
        policy: directOwner ? 'read' : 'write', preservePrincipal: true, schema: run, ownerRoute: 'cancelRun', outputSchema: routes.cancelRun.schema,
        async invoke({ context, value }) {
            const result = await services.runs?.cancel({ context, ...value }) ?? localFailure({ message: 'Run control unavailable' });
            return result.ok && result.value.runId !== value.runId ? localFailure({ code: 'protocol_mismatch', message: 'Cancellation receipt identifies another run' }) : result;
        } }),
        search: { keywords: ['stop working', 'cancel reply', 'end turn'],
            queries: ['Can you stop the assistant\'s current run?', 'Cancel the response that\'s still running.'] } };
    return directOwner ? definition : { ...definition, exactApproval: true };
}

export function runDefinitions(required: { services: OwnerServices; context: CallContext }) {
    return [
        { ...serviceDefinition({ name: 'om_runs_events', capability: 'Show what happened during an assistant run. Continue after the last returned sequence', policy: 'read', schema: run.extend({ after: z.number().int().nonnegative().safe() }), ownerRoute: 'runEvents',
            invoke: async ({ context, value }) => runEventsOutput({ outcome: await (required.services.runs?.events({ context, ...value }) ?? localFailure({ message: 'Run storage unavailable' })) }) }),
            search: { keywords: ['turn events', 'run log', 'trace steps'],
                queries: ['What happened during that run?', 'Can you show me the next events from this turn?'] } },
        runCancelDefinition(required),
    ];
}

/** Keep a contiguous event prefix within the tool envelope, preserving sequence cursors.
 * An individually oversized event fails explicitly; no event is silently skipped or altered.
 * @complexity O(event bytes), <=128 events; O(64 KiB) output and no further I/O.
 */
function runEventsOutput(required: { outcome: Outcome<z.infer<typeof routes.runEvents.schema>> }): Outcome<unknown> {
    if (!required.outcome.ok) return required.outcome;
    const page = required.outcome.value;
    const events: typeof page.events = [];
    let bytes = 0;
    for (const event of page.events) {
        bytes += Buffer.byteLength(JSON.stringify(event)) + 1;
        if (bytes > 60000) break;
        events.push(event);
    }
    if (page.events.length && !events.length) return localFailure({ code: 'limit_exceeded', message: 'Run event exceeds the tool output bound' });
    return { ok: true, value: { ...page, events, status: events.length < page.events.length ? 'running' : page.status } };
}
