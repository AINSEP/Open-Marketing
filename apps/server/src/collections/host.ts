import { parseBoundary, type Outcome } from '@open-marketing/contracts';
import type { AgentToolDefinition, ToolRegistration } from '@jini-ai/core';
import type { Clock, IdGenerator } from '@jini-ai/core/primitives';
import {
    buildContentTypesRegistrations, contentTypesAgentToolCatalog,
    type ContentTypeListPort, type ContentTypeRepoPort, type IndexProvisionerPort, type TeardownIndexProvisionerPort,
} from '@jini-ai/cms/content-types';
import { buildEntriesRegistrations, entriesAgentToolCatalog, type EntryListPort, type EntryRepoPort } from '@jini-ai/cms/entries';
import { z } from 'zod';
import { activePrincipalId, sameWorkspace, workspaceCollectionsAuthorize } from './authorize.js';
import { collectionDenied, collectionFailure } from './errors.js';
import type { CollectionOutbox, CollectionOutboxEvent } from './outbox.js';
import type { CollectionReview, CollectionSummary, CollectionTool, CollectionsHost } from './types.js';

const emptyInputSchema = { type: 'object', additionalProperties: false, properties: {} } as const;
const workspaceDenial = { code: 'forbidden', message: 'Collections are scoped to the active workspace' } as const;

/** Everything the host binding supplies; persistence and authorization stay caller-owned. */
export interface CollectionsHostDependencies {
    workspaceId: string;
    contentTypeRepo: ContentTypeRepoPort & ContentTypeListPort;
    entryRepo: EntryRepoPort & EntryListPort;
    indexProvisioner: IndexProvisionerPort & TeardownIndexProvisionerPort;
    outbox: CollectionOutbox;
    clock: Clock;
    ids: IdGenerator;
    removeEntry(required: { workspaceId: string; id: string; expectedVersion: number }): Promise<'removed' | 'missing' | 'version-changed'>;
}

export const collectionEntryDeleteInputSchema = z.strictObject({
    id: z.string().min(1).max(128).describe('The entry id from collections_entry_list.'),
    expectedVersion: z.number().int().nonnegative().describe("The entry's current version; a stale value is refused."),
});

/** Jini's Collections catalogs plus the one host tool they deliberately omit: entry deletion.
 * Every handler runs under the workspace-scoped authorization port; deletion additionally needs
 * an exact owner approval card before this host is invoked.
 * @example const host = createCollectionsHost({ workspaceId, contentTypeRepo, entryRepo, ... });
 * @complexity O(c) catalog construction for c entries; each call is one bounded Jini handler.
 */
export function createCollectionsHost(required: CollectionsHostDependencies): CollectionsHost {
    const authorize = workspaceCollectionsAuthorize({ workspaceId: required.workspaceId });
    const outbox = collectionOutboxPort(required);
    const registrations: ToolRegistration[] = [
        ...buildContentTypesRegistrations({ authorize, workspaceId: required.workspaceId, clock: required.clock, idGen: required.ids,
            outbox, contentTypeRepo: required.contentTypeRepo, contentTypeIndexProvisioner: required.indexProvisioner }),
        ...buildEntriesRegistrations({ authorize, workspaceId: required.workspaceId, clock: required.clock, idGen: required.ids, outbox,
            entryRepo: required.entryRepo, contentTypeRepo: required.contentTypeRepo }),
    ];
    const catalog = new Map<string, AgentToolDefinition>([...contentTypesAgentToolCatalog, ...entriesAgentToolCatalog]
        .map(entry => [entry.name, entry] as const));
    const tools: CollectionTool[] = registrations.map(registration => {
        const entry = catalog.get(registration.descriptor.id);
        if (!entry) throw new Error('Collections catalog is missing ' + registration.descriptor.id);
        return jiniTool({ registration, catalog: entry, required });
    });
    tools.push(entryDeleteTool(required));
    return { workspaceId: required.workspaceId, tools, describe: () => describeCollections(required) };
}

/** One Jini registration as an OM-callable tool. The handler validates its own input. */
function jiniTool(input: { registration: ToolRegistration; catalog: AgentToolDefinition; required: CollectionsHostDependencies }): CollectionTool {
    const { registration, catalog, required } = input;
    const effects = catalog.sideEffects === 'none' ? 'read' : catalog.sideEffects === 'deletes-durable-state' ? 'destructive' : 'write';
    return {
        name: registration.descriptor.id,
        description: registration.descriptor.description ?? catalog.description,
        inputSchema: registration.descriptor.inputSchema ?? catalog.inputSchema ?? emptyInputSchema,
        effects,
        async invoke({ context, input, operationId, signal }) {
            if (!sameWorkspace({ context, workspaceId: required.workspaceId })) return collectionDenied(workspaceDenial);
            try {
                const value = await registration.handler({ executionId: operationId ?? context.correlationId, operationId,
                    principal: { id: activePrincipalId(context.principal), roles: [context.principal.kind] },
                    run: { id: context.runId ?? context.correlationId }, input, signal: signal ?? new AbortController().signal });
                return { ok: true, value };
            } catch (error) {
                return collectionFailure({ error });
            }
        },
    };
}

/** Entry removal: reviewed by the approval card, then version-checked again at invocation. */
function entryDeleteTool(required: CollectionsHostDependencies): CollectionTool {
    const schema = collectionEntryDeleteInputSchema;
    return {
        name: 'collections_entry_delete',
        description: `Permanently remove one Collection entry and its saved revision history.
Use when: You want a specific record deleted after the owner approves its exact title.
Don't use when: You only want to withdraw a published entry from display — use collections_entry_unpublish instead.
Arguments: Read the entry ID and current version with collections_entry_list.
Returns: An object with the deleted entry id and deleted set to true.
Side effects: Removes the reviewed entry and its revision history. Other entries and the Collection definition are retained.
Fails when: The entry is missing (unavailable) `
            + `or its version changed after the read (conflict).`,
        inputSchema: z.toJSONSchema(schema, { io: 'input' }),
        effects: 'destructive',
        async review({ context, input }) {
            if (!sameWorkspace({ context, workspaceId: required.workspaceId })) return collectionDenied(workspaceDenial);
            const parsed = parseBoundary({ schema, input });
            if (!parsed.ok) return parsed;
            const entry = await required.entryRepo.findById({ workspaceId: required.workspaceId, id: parsed.value.id });
            if (!entry) return collectionDenied({ code: 'unavailable', message: 'Entry not found in this workspace' });
            if (entry.version !== parsed.value.expectedVersion) return collectionDenied({ code: 'conflict', message: 'Entry changed; read it again before deleting' });
            const review: CollectionReview = { title: 'Delete this entry permanently?', name: entry.title, kind: 'Collection entry (' + entry.type + ')' };
            return { ok: true, value: review };
        },
        async invoke({ context, input }) {
            if (!sameWorkspace({ context, workspaceId: required.workspaceId })) return collectionDenied(workspaceDenial);
            const parsed = parseBoundary({ schema, input });
            if (!parsed.ok) return parsed;
            const removed = await required.removeEntry({ workspaceId: required.workspaceId, ...parsed.value });
            if (removed === 'removed') return { ok: true, value: { id: parsed.value.id, deleted: true } };
            return removed === 'missing'
                ? collectionDenied({ code: 'unavailable', message: 'Entry not found in this workspace' })
                : collectionDenied({ code: 'conflict', message: 'Entry changed; read it again before deleting' });
        },
    };
}

/** Accepts both the narrow domain events and the full kernel events Jini's wrappers emit. */
function collectionOutboxPort(required: CollectionsHostDependencies) {
    return {
        async enqueue(event: Partial<CollectionOutboxEvent> & Pick<CollectionOutboxEvent, 'name' | 'payload'>): Promise<void> {
            await required.outbox.enqueue({
                id: event.id ?? required.ids.newId(),
                workspaceId: event.workspaceId ?? required.workspaceId,
                name: event.name,
                occurredAt: event.occurredAt ?? new Date(required.clock.nowMs()).toISOString(),
                payload: event.payload,
                ...(event.actorId ? { actorId: event.actorId } : {}),
                ...(event.actor ? { actor: event.actor } : {}),
            });
        },
        /** No OM consumer drains the outbox yet; the polling half of Jini's port is inert. */
        async claimPending(): Promise<[]> { return []; },
        async markDelivered(): Promise<void> {},
        async markFailed(): Promise<void> {},
    };
}

/** Type names, fields and live row counts only; never entry contents. */
async function describeCollections(required: CollectionsHostDependencies): Promise<Outcome<readonly CollectionSummary[]>> {
    try {
        const types = await required.contentTypeRepo.listByWorkspace({ workspaceId: required.workspaceId });
        const entries = await required.entryRepo.listByWorkspace({ workspaceId: required.workspaceId });
        const counts = new Map<string, number>();
        for (const entry of entries) counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
        return { ok: true, value: [...types].sort((left, right) => left.key.localeCompare(right.key)).map(type => ({
            key: type.key, label: type.label, status: type.status, entries: counts.get(type.key) ?? 0,
            fields: type.fields.map(field => ({ name: field.name, kind: field.kind,
                ...(field.required ? { required: true as const } : {}), ...(field.queryable ? { queryable: true as const } : {}) })),
        })) };
    } catch {
        return collectionDenied({ code: 'unavailable', message: 'Collections could not be read' });
    }
}
