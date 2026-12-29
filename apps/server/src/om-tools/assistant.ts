import { conversationCursorSchema, conversationMoveSchema, conversationDispositionSchema, assistantSettingsSchema, conversationNavigationSchema, conversationSeedSchema, idSchema, pageQuerySchema, parseBoundary, type CallContext, type Outcome } from '@open-marketing/contracts';
import { fitsToolOutput, resourceId, toolOutputMaxBytes } from '../om-tool-schema.js';
import { z } from 'zod';
import type { OwnerServices } from '../inbound/owner.js';
import { routes } from '../cli/http.js';
import { localFailure } from '../composition/local-auth.js';
import { changesCliPermissions } from '../conversations.js';
import { isOwnerClick, type OmToolDefinition } from '../om-tool-types.js';
import { checkedDigest } from './dispatch-operation.js';
import { serviceDefinition, workspaceItemReview } from './service-definition.js';

const helperRestartTool = 'om_assistant_helper_restart';
const conversationCursor = conversationCursorSchema.optional().describe('Continuation cursor returned by the previous page. Omit for the first page.');

export function assistantReadDefinitions({ services }: { services: OwnerServices }) {
    return [
        serviceDefinition({ name: 'om_assistant_helper_status', capability: `Read the local assistant helper process state.
Use when: You need to check whether the assistant helper is ready or recovering.
Arguments: None.
Returns: State is running, restarting, or stopped.
Side effects: None.
Fails when: Helper status cannot be read (unavailable)`, schema: z.strictObject({}), policy: 'read', ownerRoute: 'assistantHelper',
            outputSchema: routes.assistantHelper.schema, invoke: async () => services.assistantHelper
                ? { ok: true, value: { state: services.assistantHelper.state({}) } }
                : localFailure({ message: 'Assistant helper status unavailable.' }) }),
        { ...serviceDefinition({ name: 'om_assistant_settings_get', capability: `Show the selected assistant model, runtimes and saved chat behavior.
Use when: You need to check the configured assistant, installed runtimes, or saved behavior preferences such as audience email visibility.
Don't use when: You want to change the saved model — use om_assistant_settings_set instead.
Arguments: Pass refresh: true to detect installed runtimes again.
Returns: Saved settings and runtime choices. If omitted, stop-on-close and audience email visibility default off. Always on, history compaction and multiple agents default on. Owner CLI permissions still apply.
Side effects: None; read-only.
Fails when: The assistant settings store or settings service cannot be read (unavailable)`, schema: z.strictObject({ refresh: z.boolean().optional().describe('Rediscover installed runtimes before returning settings.') }), policy: 'read', ownerRoute: 'assistantSettings', outputSchema: routes.assistantSettings.schema,
            invoke: async ({ context, value }) => services.conversations?.settings({ context, ...value }) ?? localFailure({ message: 'Assistant settings unavailable' }) }),
            search: { keywords: ['assistant model', 'available runtimes', 'which assistant'],
                queries: ['What assistant am I using?', 'Can you check which runtimes are installed now?', 'Are email addresses shown in the audience table?'] } },
        { ...serviceDefinition({ name: 'om_assistant_cli_launches', capability: `Read recent redacted command-line launches by the assistant.
Use when: You want to identify the last CLI process started or inspect recent launch diagnostics.
Don't use when: You only need the current model selection — use om_assistant_settings_get instead.
Arguments: A bound run limits results to that run. Standalone owners can see recent launches.
Returns: A list of redacted launches, newest first. Compare runId to locate a run.
Side effects: None; read-only.
Fails when: Launch evidence cannot be fetched (unavailable) or an individual launch is too large to return (limit_exceeded)`,
            schema: z.strictObject({}), policy: 'read', ownerRoute: 'cliLaunches', preservePrincipal: true,
            invoke: async ({ context }) => {
                const outcome = await services.conversations?.cliLaunches?.({ context }) ?? localFailure({ message: 'CLI launch evidence unavailable.' });
                const runId = context.principal.kind === 'agent' ? context.principal.runId : context.runId;
                return launchEvidence({ outcome, runId, owner: context.principal.kind === 'owner' });
            } }),
            search: { keywords: ['CLI log', 'assistant launched', 'debug'],
                queries: ['Which CLI was started for this chat?', 'Show me the recent assistant launches.'] } },
        { ...serviceDefinition({ name: 'om_conversations_list', capability: `Find saved assistant conversations or search chat history.
Use when: You remember a topic or want a list of past conversations.
Don't use when: You know the chat ID and need the transcript — use om_conversations_get instead.
Arguments: Omit query for a paginated list. Text searches have no continuation cursor.
Returns: Conversation summaries in items. Use conversationId to read or reopen one.
Side effects: None; read-only.
Fails when: Search text is invalid (invalid_input) or stored chats or history search cannot be read (unavailable)`, schema: pageQuerySchema.extend({ cursor: conversationCursor, query: z.string().trim().max(200).optional().describe('Words to look for in saved chat history.'), disposition: conversationDispositionSchema.optional().describe('List archived or trashed conversations. Omit for active chats.'), limit: z.number().int().min(1).max(10).describe('Maximum conversations to return.') }), policy: 'read', ownerRoute: 'conversations', outputSchema: routes.conversations.schema,
            invoke: async ({ context, value: query }) => services.conversations?.list({ context, query }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
            search: { keywords: ['old chats', 'search history', 'find conversation'],
                queries: ['Find my old chat about summer ads.', 'Where\'s the conversation about the fall launch?'] } },
        { ...serviceDefinition({ name: 'om_conversations_get', capability: `Read messages from one saved conversation.
Use when: You know which chat you want and need its messages.
Don't use when: You still need to discover the chat ID — use om_conversations_list instead.
Arguments: Pass conversationId from the list as id. Reuse cursor for the next page and lower limit for long messages.
Returns: A conversation summary, messages and cursor. Read messages for the transcript.
Side effects: None; read-only.
Fails when: The requested conversation is absent from the caller's scope (forbidden)`, schema: pageQuerySchema.extend({ cursor: conversationCursor, id: resourceId.describe('Conversation ID from the chats list.'), limit: z.number().int().min(1).max(5).describe('Maximum messages in this page.') }), policy: 'read', ownerRoute: 'conversation', outputSchema: routes.conversation.schema,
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
    const name = 'om_assistant_settings_set';
    const schema = assistantSettingsSchema.safeExtend({
        behaviorOnly: z.boolean().optional().describe('Apply only chatBehavior and preserve the latest saved selection.'),
        ifUnset: z.boolean().optional().describe('Save only if the workspace has no previous selection.'),
    });
    const ownerAssistantWrite = ({ context, input }: { context: CallContext; input: unknown }) => {
        const parsed = schema.safeParse(input);
        return parsed.success && changesCliPermissions(parsed.data) && required.services.isAuthenticatedOwnerRun?.({ context }) === true;
    };
    return { ...serviceDefinition({ name, capability: `Save assistant selection and chat behavior for the workspace.
Use when: The owner asks to change the assistant selection or a chat behavior preference.
Don't use when: You are still checking which options exist — use om_assistant_settings_get instead.
Arguments: Read om_assistant_settings_get first. Supply the selection and only the preferences to change. Use declared provider identifiers for provider-key selection. CLI permissions can be changed by the signed-in owner or their assistant in chat. Pass ifUnset for first-time setup only.
Returns: Saved settings, ready and status. Reload settings if the runtime or model inventory was omitted.
Side effects: Updates saved preferences. History compaction runs at the next server start. Subagent preferences are subject to the existing owner CLI permissions.
Fails when: The selection is invalid (invalid_input) or a non-owner attempts to change restricted CLI permissions (forbidden)`,
        schema,
        policy: 'write', sideEffects: 'local-preference', ownerRoute: 'setAssistantSettings', ownerOnly: true,
        // Keep the saved selection in the receipt even when the inventory needs a separate read.
        outputSchema: routes.setAssistantSettings.schema.transform(value => fitsToolOutput({ value }) ? value
            : { settings: value.settings, ready: value.ready, status: value.status }),
        invoke: async ({ context, value: { ifUnset, behaviorOnly, ...settings } }) => required.services.conversations?.setSettings({ context, settings, ifUnset, behaviorOnly }) ?? localFailure({ message: 'Assistant settings unavailable' }) }),
        ownerAssistantWrite,
        search: { keywords: ['switch assistant', 'choose model', 'assistant preferences', 'model selection'],
            queries: ['Can you change my assistant selection?', 'Use this assistant for my next chat.', 'Show contact email addresses in the audience table.'] } };
}

async function restartHelper({ context, operationId, services }: { context: CallContext; operationId?: string; services: OwnerServices }) {
    if (!isOwnerClick({ context })) return localFailure({ code: 'forbidden', message: 'Only the owner can restart the assistant helper.' });
    const { assistantHelper, audit } = services;
    if (!assistantHelper || !audit || !operationId) return localFailure({ message: 'Assistant helper restart unavailable.' });
    const argumentsDigest = checkedDigest({ value: { tool: helperRestartTool, input: {} } });
    const recorded = await audit.record({ context, entry: { operationId, kind: 'dispatch', argumentsDigest, references: [] } });
    return recorded.ok ? assistantHelper.restart({ context }) : recorded;
}

export function assistantDefinitions({ services }: { services: OwnerServices }): OmToolDefinition[] {
    return [
        { ...serviceDefinition({ name: helperRestartTool, capability: `Restart the local assistant helper after automatic retries end.
Use when: The signed-in owner wants to recover a stopped helper.
Arguments: None.
Returns: The assistant helper state after startup.
Side effects: Starts a new helper process and resets the retry budget.
Fails when: The helper is running or recovering (conflict), could not start (unavailable), or the caller is outside the signed-in owner session (forbidden)`,
            schema: z.strictObject({}), policy: 'write', sideEffects: 'local', ownerOnly: true, preservePrincipal: true, bindOperationId: true,
            outputSchema: routes.assistantHelper.schema, invoke: input => restartHelper({ ...input, services }) }),
            authenticatedOwnerOnly: true },
        { ...serviceDefinition({ name: 'om_conversation_rename', capability: `Rename a saved assistant conversation.
Use when: You want a new title that makes this chat easier to identify.
Don't use when: You want to switch to an existing chat — use om_conversations_open instead.
Arguments: Pass conversationId from om_conversations_list.
Returns: The updated chat summary. Use conversationId to refer to the renamed chat.
Side effects: Changes the title. The messages remain in the same conversation.
Fails when: The title is invalid (invalid_input) or the chat cannot be renamed in this scope (forbidden)`, policy: 'write', schema: z.strictObject({ conversationId: idSchema.describe('Conversation to rename.'), title: z.string().trim().min(1).max(200).describe('New title to display in Studio.') }), ownerRoute: 'renameConversation', outputSchema: routes.renameConversation.schema,
            invoke: async ({ context, value }) => services.conversations?.rename({ context, ...value }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
            search: { keywords: ['change chat title', 'rename thread', 'label conversation'],
                queries: ['Can you call this chat Spring Launch?', 'Rename this conversation to Budget Review.'] } },
        { ...serviceDefinition({ name: 'om_conversations_create', capability: `Start a new assistant conversation in Studio.
Use when: You want a separate chat for a new topic.
Don't use when: You want to resume a saved chat — use om_conversations_open instead.
Arguments: Omit seed for a blank chat. To split a chat, pass seed with a title and the earlier excerpts. The authenticated session determines the workspace.
Returns: The new chat summary and conversationId. A run-bound call also returns a navigation request.
Side effects: Creates a chat, blank or starting with the excerpts, and requests navigation if called from a run. Older chats are retained.
Fails when: The conversation service cannot create a new chat (unavailable)`, policy: 'write', schema: z.strictObject({ seed: conversationSeedSchema.optional().describe('Title and earlier excerpts for the new chat, when splitting a long one.') }), ownerRoute: 'createConversation',
            invoke: async ({ context, value }) => {
                const created = await services.conversations?.create({ context, seed: value.seed }) ?? localFailure({ message: 'Conversation storage unavailable' });
                if (!created.ok || !context.runId) return created;
                return { ok: true, value: { ...created.value, ...conversationNavigation({ conversationId: created.value.conversationId }) } };
            } }),
            search: { keywords: ['new conversation', 'fresh chat', 'start over'],
                queries: ['Start a fresh chat for this campaign.', 'Can you open a new conversation for me?'] } },
        { ...serviceDefinition({ name: 'om_conversations_open', capability: `Open an existing assistant conversation in Studio.
Use when: You have identified a previous chat and want to switch to it in the UI.
Don't use when: You need the old messages in your current chat — use om_conversations_get instead.
Arguments: Use conversationId from om_conversations_list. Attached Studio opens it at turn end.
Returns: A Studio navigation object with the destination conversationId.
Side effects: Requests a chat switch in Studio. Saved chats and messages are preserved.
Fails when: The requested chat cannot be opened in the active workspace (forbidden)`, policy: 'write', sideEffects: 'local', schema: conversationNavigationSchema.pick({ conversationId: true }),
            invoke: async ({ context, value }) => {
                if (!services.conversations) return localFailure({ message: 'Conversation storage unavailable' });
                const found = await services.conversations.store({ context }).get({ id: value.conversationId });
                return found ? { ok: true, value: conversationNavigation(value) } : localFailure({ code: 'forbidden', message: 'Conversation unavailable in owner scope' });
            } }),
            search: { keywords: ['switch chat', 'show old conversation', 'navigate'],
                queries: ['Can you take me back to that chat?', 'Open the spring campaign conversation.'] } },
        { ...serviceDefinition({ name: 'om_conversation_move', capability: `Archive a saved chat or restore it from Archive or Trash.
Use when: You want to tidy your chat list or recover something you moved.
Don't use when: You need to move a chat into Trash — use om_conversations_delete instead.
Arguments: Use a conversation ID from om_conversations_list. Filter by disposition to find archived or trashed chats.
Returns: An object with moved set to true. Refresh the relevant list to locate the conversation.
Side effects: Moves the conversation between disposition lists while retaining its messages.
Fails when: The specified chat is unavailable from the source disposition (forbidden)`, policy: 'write',
            schema: conversationMoveSchema, ownerRoute: 'moveConversation', outputSchema: routes.moveConversation.schema,
            invoke: async ({ context, value }) => services.conversations?.move?.({ context, ...value }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
            search: { keywords: ['archive chat', 'restore conversation', 'recover chat'],
                queries: ['Archive this old conversation.', 'Can you bring that chat back from the archive?'] } },
        { ...serviceDefinition({ name: 'om_conversations_delete', capability: `Move a saved conversation to Trash.
Use when: You want to remove a conversation from the active list and keep it recoverable.
Don't use when: You want to archive the chat — use om_conversation_move instead.
Arguments: Pass conversationId from om_conversations_list. Review the exact chat before confirming.
Returns: An object with deleted set to true when the move succeeded.
Side effects: Moves the chat to Trash, where it remains recoverable. A running turn must be stopped first.
Fails when: A turn is still active (conflict) or the chat is outside the caller's scope during review (forbidden)`, policy: 'destructive',
            schema: z.strictObject({ conversationId: resourceId.describe('Conversation ID of the chat to move to Trash.') }), ownerRoute: 'deleteConversation', outputSchema: routes.deleteConversation.schema,
            async prepareReview({ context, value }) {
                const found = await services.conversations?.store({ context }).get({ id: value.conversationId });
                return found ? workspaceItemReview({ title: 'Delete this conversation?', name: found.title ?? 'New chat', kind: 'Conversation' })
                    : localFailure({ code: 'forbidden', message: 'Conversation unavailable in owner scope' });
            },
            invoke: async ({ context, value }) => services.conversations?.delete({ context, ...value }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
            search: { keywords: ['trash chat', 'remove conversation', 'delete conversation'],
                queries: ['Can you move this conversation to Trash?', 'Delete my old test chat.'] } },
    ];
}

function conversationNavigation({ conversationId }: { conversationId: string }) {
    return { navigation: conversationNavigationSchema.parse({ kind: 'open-conversation', conversationId }) };
}

const run = z.strictObject({ runId: idSchema.describe('Assistant run ID, distinct from the conversation ID.') });
export const runCancelToolName = 'om_runs_cancel';

/** Stopping a run is not spend, post, send or delete, so no caller needs an approval card. */
export function runCancelDefinition({ services, context }: { services: OwnerServices; context: CallContext }): OmToolDefinition {
    const directOwner = context.principal.kind === 'owner' && context.runId === undefined;
    return { ...serviceDefinition({ name: runCancelToolName, sideEffects: 'local', capability: `Stop one assistant run.
Use when: An assistant response is still in progress and you want to end that turn.
Don't use when: You want to remove work from the background job queue — use om_jobs_cancel instead.
Arguments: Use the live run ID. Cancelling the current run may interrupt delivery of its receipt.
Returns: A cancellation receipt with runId identifying the affected run.
Side effects: Requests cancellation. Actions that completed earlier in the turn are left alone.
Fails when: The run is outside the caller's scope (forbidden) or the cancellation receipt identifies another run (protocol_mismatch)`,
        policy: directOwner ? 'read' : 'write', preservePrincipal: true, schema: run, ownerRoute: 'cancelRun', outputSchema: routes.cancelRun.schema,
        async invoke({ context, value }) {
            const result = await services.runs?.cancel({ context, ...value }) ?? localFailure({ message: 'Run control unavailable' });
            return result.ok && result.value.runId !== value.runId ? localFailure({ code: 'protocol_mismatch', message: 'Cancellation receipt identifies another run' }) : result;
        } }),
        search: { keywords: ['stop working', 'cancel reply', 'end turn'],
            queries: ['Can you stop the assistant\'s current run?', 'Cancel the response that\'s still running.'] } };
}

export function runDefinitions(required: { services: OwnerServices; context: CallContext }) {
    return [
        { ...serviceDefinition({ name: 'om_runs_events', capability: `Read events from one assistant run.
Use when: You want to inspect what happened in a turn or catch up from a known sequence.
Don't use when: You need to stop the turn — use om_runs_cancel instead.
Arguments: Use the last observed sequence as after, or 0 for the first page.
Returns: Run status and events. Continue after the last returned event sequence.
Side effects: None; read-only.
Fails when: The requested run cannot be read in this workspace (forbidden) or its first event exceeds the response size (limit_exceeded)`, policy: 'read', schema: run.extend({ after: z.number().int().nonnegative().safe().describe('Return events after this sequence. Use 0 to start.') }), ownerRoute: 'runEvents',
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
