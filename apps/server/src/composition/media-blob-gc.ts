import {
    computeBlobStorageKey, DEFAULT_GC_GRACE_MS, runBlobGcDeletePass, runBlobGcUnlinkPass,
    type BlobGcJournalRepoPort,
} from '@jini-ai/cms/media';
import { digestSchema, idSchema } from '@open-marketing/contracts';
import type { JiniMediaDependencies } from '@open-marketing/media-library';
import { z } from 'zod';
import { catalogMediaRepos, type MediaSql } from './media-record-store.js';

const batchSize = 16;
const entrySchema = z.object({ id: idSchema, workspaceId: idSchema, sha256: digestSchema,
    storageKey: z.string().max(1024), journaledAt: z.iso.datetime({ offset: true }) });

/** Jini's pending unlink journal survives a restart between the committed delete and the physical unlink. */
function bindJournal({ db, context }: MediaSql): BlobGcJournalRepoPort {
    const scope = [context.scope.ownerId, context.scope.workspaceId];
    return {
        async save(entry) {
            const { id, sha256, storageKey, journaledAt } = entrySchema.parse(entry);
            await db.query({ text: 'INSERT INTO server_media_blob_gc VALUES ($1,$2,$3,$4,$5,$6)', values: [...scope, id, sha256, storageKey, journaledAt] });
        },
        async list() {
            const result = await db.query({ text: `SELECT id, workspace_id AS workspaceId, sha256, storage_key AS storageKey, journaled_at AS journaledAt
                FROM server_media_blob_gc WHERE owner_id=$1 AND workspace_id=$2 ORDER BY journaled_at,id LIMIT $3`, values: [...scope, batchSize] });
            return entrySchema.array().max(batchSize).parse(result.rows);
        },
        async remove({ id }) {
            await db.query({ text: 'DELETE FROM server_media_blob_gc WHERE owner_id=$1 AND workspace_id=$2 AND id=$3', values: [...scope, id] });
        },
    };
}

// Package attachments and rendition rows can own the same key without their own canonical blob row.
// A trashed or provisional media record still owns its source.
const recordReference = `(
    (reference.kind='media' AND reference.workspace_id=$2 AND json_extract(reference.payload,'$.source.sha256')=$3)
    OR json_extract(reference.payload,'$.storageKey')=$4
)`;

async function deferEntry({ db, context, id, journaledAt }: MediaSql & { id: string; journaledAt: string }): Promise<void> {
    await db.query({ text: 'UPDATE server_media_blob_gc SET journaled_at=$4 WHERE owner_id=$1 AND workspace_id=$2 AND id=$3',
        values: [context.scope.ownerId, context.scope.workspaceId, id, journaledAt] });
}

async function hasByteOwner({ db, context, sha256, storageKey, deleting = false }: MediaSql & { sha256: string; storageKey: string; deleting?: boolean }): Promise<boolean> {
    const result = await db.query({ text: `SELECT 1 FROM server_media_record reference WHERE
        ($5=0 OR NOT (reference.owner_id=$1 AND reference.workspace_id=$2 AND reference.kind='blob' AND reference.record_key=$3))
        AND ${recordReference} LIMIT 1`, values: [context.scope.ownerId, context.scope.workspaceId, sha256, storageKey, deleting ? 1 : 0] });
    return result.rows.length > 0;
}

/** Jini can tombstone a hash while an upload of the same bytes is still saving its row. Such a tombstone keeps its old
 * date, so purging that owner later would skip the grace period. A blob with a media owner is live; its purge restamps it.
 * Package and rendition owners stay tombstoned: nothing would tombstone their bytes again, and they already block unlink.
 */
async function reviveOwnedBlobs({ db, context }: MediaSql): Promise<void> {
    await db.query({ text: `UPDATE server_media_record AS blob SET payload=json_set(json_remove(blob.payload,'$.tombstonedAt'),'$.status','active')
        WHERE blob.owner_id=$1 AND blob.workspace_id=$2 AND blob.kind='blob' AND json_extract(blob.payload,'$.status')='tombstoned'
        AND EXISTS (SELECT 1 FROM server_media_record reference WHERE reference.workspace_id=$2
            AND reference.kind='media' AND json_extract(reference.payload,'$.source.sha256')=blob.record_key)`,
        values: [context.scope.ownerId, context.scope.workspaceId] });
}

/** One failing item must not starve the rest. The first failure is reported after every item has had its turn. */
async function eachIsolated<T>({ items, run }: { items: readonly T[]; run(required: { item: T }): Promise<unknown> }): Promise<{ error: unknown }[]> {
    const failures: { error: unknown }[] = [];
    for (const item of items) {
        try { await run({ item }); }
        catch (error) { failures.push({ error }); }
    }
    return failures;
}

async function dueBlobs({ db, context, cutoff, after }: MediaSql & { cutoff: string; after: string }): Promise<string[]> {
    const result = await db.query({ text: `SELECT blob.record_key AS sha256 FROM server_media_record blob
        WHERE owner_id=$1 AND workspace_id=$2 AND kind='blob' AND json_extract(payload,'$.status')='tombstoned'
        AND julianday(json_extract(payload,'$.tombstonedAt')) <= julianday($3)
        AND record_key>$4 ORDER BY record_key LIMIT $5`,
        values: [context.scope.ownerId, context.scope.workspaceId, cutoff, after, batchSize] });
    return z.array(z.object({ sha256: digestSchema })).max(batchSize).parse(result.rows).map(row => row.sha256);
}

/** Run the two CMS passes against the complete workspace inventory, including unpublished attachments.
 * Jini serializes both passes with uploads/renditions on the same hash. OM's package writes use that lock too.
 */
export function bindMediaBlobGc(required: MediaSql & Pick<JiniMediaDependencies, 'blobStore' | 'clock' | 'idGen'>) {
    const { context, clock, idGen, blobStore } = required;
    const { workspaceId } = context.scope;
    const { mediaRepo, blobRepo } = catalogMediaRepos(required);
    const journalRepo = bindJournal(required);
    const referenceProbes = { async hasLiveEntryRefs({ sha256 }: { sha256: string }) {
        const blob = await blobRepo.findByHash({ workspaceId, sha256 });
        return !blob || hasByteOwner({ ...required, sha256, storageKey: blob.storageKey, deleting: true });
    } };
    /** Unlink one journalled key. A failed entry moves behind the others so it cannot fill the batch for good. */
    async function unlink({ item: entry }: { item: z.infer<typeof entrySchema> }): Promise<void> {
        const sha256 = digestSchema.parse(entry.sha256);
        try {
            await runBlobGcUnlinkPass({ input: { workspaceId }, deps: {
                blobRepo, journalRepo: { ...journalRepo, list: async () => [entry] },
                blobStore: { ...blobStore, async remove({ storageKey }) {
                    if (storageKey !== computeBlobStorageKey({ workspaceId, sha256 })) throw new Error('Unexpected media blob storage key');
                    if (!await hasByteOwner({ ...required, sha256, storageKey })) await blobStore.remove({ storageKey });
                } },
            } });
        } catch (error) {
            await deferEntry({ ...required, id: entry.id, journaledAt: new Date(clock.nowMs()).toISOString() });
            throw error;
        }
    }
    let after = '';
    return async function collectMediaBlobs(): Promise<void> {
        await reviveOwnedBlobs(required);
        const cutoff = new Date(clock.nowMs() - DEFAULT_GC_GRACE_MS).toISOString();
        const candidates = await dueBlobs({ ...required, cutoff, after });
        after = candidates.length === batchSize ? candidates.at(-1)! : '';
        const deletes = await eachIsolated({ items: candidates, run: ({ item: sha256 }) =>
            runBlobGcDeletePass({ deps: { mediaRepo, blobRepo, journalRepo, clock, idGen, referenceProbes }, input: { workspaceId, sha256 } }) });
        const entries = entrySchema.array().parse(await journalRepo.list({ workspaceId }));
        const failures = [...deletes, ...await eachIsolated({ items: entries, run: unlink })];
        if (failures.length) throw failures[0].error;
    };
}
