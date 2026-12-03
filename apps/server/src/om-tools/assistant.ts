import { assistantSettingsSchema, idSchema, pageQuerySchema, type Outcome } from '@open-marketing/contracts';
import { resourceId } from '../om-tool-schema.js';
import { z } from 'zod';
import type { OwnerServices } from '../inbound/owner.js';
import { routes } from '../cli/http.js';
import { localFailure } from '../composition/local-auth.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition } from './service-definition.js';

export function assistantReadDefinitions({ services }: { services: OwnerServices }) {
    const empty = z.strictObject({});
    return [
        serviceDefinition({ name: 'om_assistant_settings_get', capability: 'Assistant selection', schema: empty, policy: 'read', ownerRoute: 'assistantSettings', outputSchema: routes.assistantSettings.schema,
            invoke: async ({ context }) => services.conversations?.settings({ context }) ?? localFailure({ message: 'Assistant settings unavailable' }) }),
        serviceDefinition({ name: 'om_conversations_list', capability: 'Conversation list and history search', schema: pageQuerySchema.extend({ query: z.string().trim().max(200).optional(), limit: z.number().int().min(1).max(10) }), policy: 'read', ownerRoute: 'conversations', outputSchema: routes.conversations.schema,
            invoke: async ({ context, value: query }) => services.conversations?.list({ context, query }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
        serviceDefinition({ name: 'om_conversations_get', capability: 'Conversation history (64 KiB output; reduce limit if exceeded)', schema: pageQuerySchema.extend({ id: resourceId, limit: z.number().int().min(1).max(5) }), policy: 'read', ownerRoute: 'conversation', outputSchema: routes.conversation.schema,
            invoke: async ({ context, value: { id: conversationId, ...query } }) => services.conversations?.read({ context, conversationId, query }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
    ];
}

export function ownerSettingsDefinition(required: { services: OwnerServices }): OmToolDefinition {
    return serviceDefinition({ name: 'om_assistant_settings_set', capability: 'Assistant selection change', schema: assistantSettingsSchema,
        policy: 'write', ownerOnly: true, ownerRoute: 'setAssistantSettings', outputSchema: routes.setAssistantSettings.schema,
        invoke: async ({ context, value: settings }) => required.services.conversations?.setSettings({ context, settings }) ?? localFailure({ message: 'Assistant settings unavailable' }) });
}

export function assistantDefinitions({ services }: { services: OwnerServices }) {
    return [
        serviceDefinition({ name: 'om_conversation_rename', capability: 'Rename conversation', policy: 'write', schema: z.strictObject({ conversationId: idSchema, title: z.string().trim().min(1).max(200) }), ownerRoute: 'renameConversation',
            invoke: async ({ context, value }) => services.conversations?.rename({ context, ...value }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
        serviceDefinition({ name: 'om_conversations_create', capability: 'Create conversation', policy: 'write', schema: z.strictObject({}), ownerRoute: 'createConversation',
            invoke: async ({ context }) => services.conversations?.create({ context }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
        serviceDefinition({ name: 'om_conversations_delete', capability: 'Permanently delete a scoped conversation after its active run stops', policy: 'destructive',
            schema: z.strictObject({ conversationId: resourceId }), ownerRoute: 'deleteConversation', outputSchema: routes.deleteConversation.schema,
            invoke: async ({ context, value }) => services.conversations?.delete({ context, ...value }) ?? localFailure({ message: 'Conversation storage unavailable' }) }),
    ];
}

/** Existing owner services supply history/run control. Cancellation may end the calling run
 * before its tool result returns; run events, rather than a completion claim, are the evidence.
 * @complexity O(1) service calls; events are capped at 128 by the owning service.
 */
export function runDefinitions({ services }: { services: OwnerServices }) {
    const run = z.strictObject({ runId: idSchema });
    return [
        serviceDefinition({ name: 'om_runs_events', capability: 'Run events; continue after the last returned sequence', policy: 'read', schema: run.extend({ after: z.number().int().nonnegative().safe() }), ownerRoute: 'runEvents',
            invoke: async ({ context, value }) => runEventsOutput({ outcome: await (services.runs?.events({ context, ...value }) ?? localFailure({ message: 'Run storage unavailable' })) }) }),
        serviceDefinition({ name: 'om_runs_cancel', sideEffects: 'local', capability: 'Cancel run; self-cancellation can end this turn before a result returns', policy: 'write', schema: run, ownerRoute: 'cancelRun',
            invoke: async ({ context, value }) => services.runs?.cancel({ context, ...value }) ?? localFailure({ message: 'Run control unavailable' }) }),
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
