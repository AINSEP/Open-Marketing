import type { ClockPort, IdPort } from '@open-marketing/contracts';
import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import { jsonScalarEquals, jsonSortKey } from '@jini-ai/db/kernel';
import { SqlContentTypeRepo } from '@jini-ai/cms/content-types/sql';
import { SqlEntryRepo } from '@jini-ai/cms/entries/sql';
import type { Expression, Kysely } from 'kysely';
import { createCollectionsHost } from './host.js';
import { createSqliteCollectionIndexProvisioner } from './indexes.js';
import type { CollectionOutbox, CollectionOutboxEvent } from './outbox.js';
import type { CollectionsHost } from './types.js';

const contentTypesTable = 'om_content_types';
const contentTypeRevisionsTable = 'om_content_type_revisions';
const entriesTable = 'om_collection_entries';
const entryRevisionsTable = 'om_collection_entry_revisions';
const eventsTable = 'om_collection_events';

type ContentTypeRow = { id: string; workspace_id: string; key: string; label: string; fields_json: string;
    status: string; version: number; tombstoned_at: string | null };
type EntryRow = { id: string; workspace_id: string; type: string; slug: string; status: string; title: string; body_json: string | null;
    fields_json: string; published_at: string | null; created_at: string; updated_at: string; version: number; deleted_at: string | null };
type EntryRevisionRow = { seq?: number; entry_id: string; workspace_id: string; op: string; state_json: string; actor_id: string;
    delegated_by_workspace_id: string | null; delegated_by_id: string | null; recorded_at: string };
type EventRow = { seq?: number; id: string; workspace_id: string; name: string; occurred_at: string; payload_json: string;
    actor_id: string | null; actor_kind: string | null };

type EntryTables = { om_collection_entries: EntryRow; om_collection_entry_revisions: EntryRevisionRow };
type EventTables = { om_collection_events: EventRow };

/** SQLite-backed Collections host over the server's already-open kernel.
 * @example const collections = createSqlCollectionsHost({ kernel, workspaceId, clock, ids });
 * @complexity O(1) construction; each call is one bounded Jini repository operation.
 */
export function createSqlCollectionsHost(required: {
    kernel: StorageKernel<Kysely<unknown>, unknown>;
    workspaceId: string;
    clock: ClockPort;
    ids: IdPort;
}): CollectionsHost {
    const contentTypeRepo = new SqlContentTypeRepo({ kernel: required.kernel,
        tables: { contentTypes: contentTypesTable, revisions: contentTypeRevisionsTable }, declaredOwners: {} });
    // No cache is derived from entry rows, so the write-settled hook has nothing to invalidate.
    const entryRepo = new SqlEntryRepo({ kernel: required.kernel, tables: { entries: entriesTable, revisions: entryRevisionsTable },
        json: entryJson({ dialect: required.kernel.dialect }), onWriteSettled: () => undefined });
    return createCollectionsHost({
        workspaceId: required.workspaceId,
        contentTypeRepo,
        entryRepo,
        indexProvisioner: createSqliteCollectionIndexProvisioner({ kernel: required.kernel, entriesTable, contentTypes: contentTypeRepo }),
        outbox: createSqlCollectionOutbox({ kernel: required.kernel }),
        clock: { nowMs: () => required.clock.now({}) },
        ids: { newId: () => required.ids.next({}) },
        removeEntry: input => removeEntry({ kernel: required.kernel, ...input }),
    });
}

/** Jini's per-dialect JSON expressions, from the same kernel the repository runs on. */
function entryJson({ dialect }: { dialect: StorageKernel<Kysely<unknown>, unknown>['dialect'] }) {
    return {
        scalarEquals: (input: { column: Expression<unknown>; path: readonly string[]; value: string | number | boolean }) =>
            jsonScalarEquals({ dialect, ...input }),
        sortKey: (input: { column: Expression<unknown>; path: readonly string[] }) => jsonSortKey({ dialect, ...input }),
    };
}

/** Durable append of Jini content events; no consumer is bound yet. */
function createSqlCollectionOutbox(required: { kernel: StorageKernel<Kysely<unknown>, unknown> }): CollectionOutbox {
    return { async enqueue(event: CollectionOutboxEvent) {
        await required.kernel.run(db => db.withTables<EventTables>().insertInto(eventsTable)
            .values({ id: event.id, workspace_id: event.workspaceId, name: event.name, occurred_at: event.occurredAt,
                payload_json: JSON.stringify(event.payload), actor_id: event.actorId ?? null, actor_kind: event.actor?.kind ?? null })
            .execute());
    } };
}

/** Version-checked hard removal of one entry and its revision rows in one transaction. */
async function removeEntry(required: { kernel: StorageKernel<Kysely<unknown>, unknown>; workspaceId: string; id: string; expectedVersion: number
}): Promise<'removed' | 'missing' | 'version-changed'> {
    return required.kernel.transaction(() => required.kernel.run(async db => {
        const current = await db.withTables<EntryTables>().selectFrom(entriesTable).select(['version'])
            .where('workspace_id', '=', required.workspaceId).where('id', '=', required.id).where('deleted_at', 'is', null)
            .executeTakeFirst();
        if (!current) return 'missing' as const;
        if (current.version !== required.expectedVersion) return 'version-changed' as const;
        const deleted = await db.withTables<EntryTables>().deleteFrom(entriesTable)
            .where('workspace_id', '=', required.workspaceId).where('id', '=', required.id)
            .where('version', '=', required.expectedVersion).where('deleted_at', 'is', null).executeTakeFirst();
        if (Number(deleted.numDeletedRows) !== 1) return 'version-changed' as const;
        await db.withTables<EntryTables>().deleteFrom(entryRevisionsTable)
            .where('workspace_id', '=', required.workspaceId).where('entry_id', '=', required.id).execute();
        return 'removed' as const;
    }));
}
