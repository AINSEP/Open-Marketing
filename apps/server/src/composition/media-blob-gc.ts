import { report, type Reporter } from '../observability/evidence.js';
import {
    computeBlobStorageKey, DEFAULT_GC_GRACE_MS, runBlobGcDeletePass, runBlobGcUnlinkPass, withSha256Lock,
    type BlobGcJournalRepoPort,
} from '@jini-ai/cms/media';
import { type ObserverPort, digestSchema, idSchema } from '@open-marketing/contracts';
import type { JiniMediaDependencies } from '@open-marketing/media-library';
import { z } from 'zod';
import { catalogMediaRepos, type MediaSql } from './media-record-store.js';
import { databaseUses, type MediaUseSource } from './media-use.js';

const batchSize = 16;
/** Searching every store is not free, so a file found in use is looked at again a day later, not every minute. */
const useRecheckMs = 86_400_000;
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
async function eachIsolated<T>({ items, run, reporter, step }: { reporter?: Reporter; step: string; items: readonly T[]; run(required: { item: T }): Promise<unknown> }): Promise<{ error: unknown }[]> {
    const failures: { error: unknown }[] = [];
    for (const item of items) {
        try { await run({ item }); }
        catch (error) { report({ reporter, error, operation: 'media.cleanup', step }); failures.push({ error }); }
    }
    return failures;
}

/** Give each deleted copy a tombstoned blob row, so the two passes below treat its file like an original's.
 * An existing blob row means the same bytes are also an uploaded file (each upload has an `original` copy row):
 * that row already tombstones them, and its grace period must not restart.
 */
async function tombstonePurgedCopies({ db, context, blobRepo, clock, idGen, after, reporter }: MediaSql & Pick<JiniMediaDependencies, 'blobRepo' | 'clock' | 'idGen'> & { after: string; reporter?: Reporter }) {
    const { ownerId, workspaceId } = context.scope;
    const result = await db.query({ text: `SELECT sha256 FROM server_media_purged_copy WHERE owner_id=$1 AND workspace_id=$2 AND sha256>$3 ORDER BY sha256 LIMIT $4`,
        values: [ownerId, workspaceId, after, batchSize] });
    const items = z.array(z.object({ sha256: z.string() })).max(batchSize).parse(result.rows);
    const failures = await eachIsolated({ items, reporter, step: 'tombstone', run: async ({ item }) => {
        const sha256 = digestSchema.parse(item.sha256);
        await withSha256Lock({ key: sha256, criticalSection: async () => {
            const now = new Date(clock.nowMs()).toISOString();
            if (!await blobRepo.findByHash({ workspaceId, sha256 })) {
                await blobRepo.save({ id: idGen.newId(), workspaceId, sha256, createdByPrincipal: ownerId, createdAt: now,
                    storageKey: computeBlobStorageKey({ workspaceId, sha256 }), status: 'tombstoned', tombstonedAt: now });
            }
            await db.query({ text: 'DELETE FROM server_media_purged_copy WHERE owner_id=$1 AND workspace_id=$2 AND sha256=$3',
                values: assetKey({ db, context, sha256 }) });
        } });
    } });
    return { failures, next: items.length === batchSize ? items.at(-1)!.sha256 : '' };
}

async function dueBlobs({ db, context, cutoff, after }: MediaSql & { cutoff: string; after: string }): Promise<string[]> {
    const result = await db.query({ text: `SELECT blob.record_key AS sha256 FROM server_media_record blob
        WHERE owner_id=$1 AND workspace_id=$2 AND kind='blob' AND json_extract(payload,'$.status')='tombstoned'
        AND julianday(json_extract(payload,'$.tombstonedAt')) <= julianday($3)
        AND record_key>$4 ORDER BY record_key LIMIT $5`,
        values: [context.scope.ownerId, context.scope.workspaceId, cutoff, after, batchSize] });
    return z.array(z.object({ sha256: digestSchema })).max(batchSize).parse(result.rows).map(row => row.sha256);
}

function assetKey({ context, sha256 }: MediaSql & { sha256: string }) {
    return [context.scope.ownerId, context.scope.workspaceId, sha256];
}

/** Every ID that has named these bytes. No answer, or an unknown ID, means use cannot be determined. */
async function purgedIds(required: MediaSql & { sha256: string }): Promise<string[] | undefined> {
    const result = await required.db.query({ text: 'SELECT asset_id AS id FROM server_media_purged_asset WHERE owner_id=$1 AND workspace_id=$2 AND sha256=$3',
        values: assetKey(required) });
    const ids = z.array(z.object({ id: z.string() })).parse(result.rows).map(row => row.id);
    return ids.length && !ids.includes('') ? ids : undefined;
}

/** True when the bytes must stay. A source that cannot be read throws, which also keeps them. */
function bindUseCheck(required: MediaSql & Pick<JiniMediaDependencies, 'clock'> & { uses: readonly MediaUseSource[]; observer: ObserverPort }) {
    const sources = [databaseUses({ query: statement => required.db.query(statement) }), ...required.uses];
    const keptUntil = new Map<string, number>();
    async function mentioned({ ids }: { ids: readonly string[] }): Promise<boolean> {
        for (const source of sources) if (await source.mentions({ ids })) return true;
        return false;
    }
    return async function inUse({ sha256 }: { sha256: string }): Promise<boolean> {
        if ((keptUntil.get(sha256) ?? 0) > required.clock.nowMs()) return true;
        const ids = await purgedIds({ ...required, sha256 });
        const used = !ids || await mentioned({ ids });
        if (used) {
            keptUntil.set(sha256, required.clock.nowMs() + useRecheckMs);
            const { traceId, correlationId } = required.context;
            try { required.observer.observe({ operation: 'server.media.cleanup', traceId, correlationId,
                outcome: ids ? 'still_referenced' : 'unknown_ownership' }); }
            catch { /* The retention decision stands even without a record. */ }
        }
        return used;
    };
}

/** Run the two CMS passes against the complete workspace inventory, including unpublished attachments.
 * Jini serializes both passes with uploads/renditions on the same hash. OM's package writes use that lock too.
 */
export function bindMediaBlobGc(required: MediaSql & Pick<JiniMediaDependencies, 'blobStore' | 'clock' | 'idGen'> & { uses: readonly MediaUseSource[]; observer: ObserverPort }) {
    const { context, clock, idGen, blobStore } = required;
    const { workspaceId } = context.scope;
    const { mediaRepo, blobRepo } = catalogMediaRepos(required);
    const journalRepo = bindJournal(required);
    const inUse = bindUseCheck(required);
    const referenceProbes = { async hasLiveEntryRefs({ sha256 }: { sha256: string }) {
        const blob = await blobRepo.findByHash({ workspaceId, sha256 });
        return !blob || await hasByteOwner({ ...required, sha256, storageKey: blob.storageKey, deleting: true }) || inUse({ sha256 });
    } };
    /** The recorded IDs are only needed while their bytes exist. */
    async function removeUnused({ sha256, storageKey }: { sha256: string; storageKey: string }): Promise<boolean> {
        if (await hasByteOwner({ ...required, sha256, storageKey }) || await inUse({ sha256 })) return false;
        await blobStore.remove({ storageKey });
        await required.db.query({ text: 'DELETE FROM server_media_purged_asset WHERE owner_id=$1 AND workspace_id=$2 AND sha256=$3',
            values: assetKey({ ...required, sha256 }) });
        return true;
    }
    /** A deferral that also fails is recorded, and the unlink failure still propagates. */
    async function requeue({ defer }: { defer: () => Promise<unknown> }, { reporter }: { reporter?: Reporter } = {}): Promise<void> {
        try { await defer(); }
        catch (failure) { report({ reporter, error: failure, operation: 'media.cleanup', step: 'defer' }); }
    }
    /** Unlink one journalled key. A failed entry moves behind the others so it cannot fill the batch for good. */
    async function unlink({ item: entry, reporter }: { reporter?: Reporter; item: z.infer<typeof entrySchema> }): Promise<void> {
        const sha256 = digestSchema.parse(entry.sha256);
        // A new use between delete and unlink must leave the journal entry available for another pass.
        let deferred = false;
        let cause: { error: unknown } | undefined;
        const defer = () => deferEntry({ ...required, id: entry.id, journaledAt: new Date(clock.nowMs()).toISOString() });
        try {
            const { failed: [refused] } = await runBlobGcUnlinkPass({ input: { workspaceId }, deps: {
                blobRepo, journalRepo: { ...journalRepo, list: async () => [entry],
                    remove: input => deferred ? defer() : journalRepo.remove(input) },
                blobStore: { ...blobStore, async remove({ storageKey }) {
                    if (storageKey !== computeBlobStorageKey({ workspaceId, sha256 })) throw new Error('Unexpected media blob storage key');
                    try { deferred = !await removeUnused({ sha256, storageKey }); }
                    catch (error) { cause = { error }; throw error; }
                } },
            } });
            // Jini reports a refused removal here instead of throwing.
            if (refused) throw cause ? cause.error : new Error(refused.error);
        } catch (error) {
            await requeue({ defer }, { reporter });
            throw error;
        }
    }
    let after = '', copyAfter = '';
    return async function collectMediaBlobs({ reporter }: { reporter?: Reporter } = {}): Promise<void> {
        async function phase<T>({ step, work }: { step: string; work: () => Promise<T> }) {
            try { return await work(); }
            catch (error) { report({ reporter, operation: 'media.cleanup', step, error }); throw error; }
        }
        await phase({ step: 'revive', work: () => reviveOwnedBlobs(required) });
        const copies = await phase({ step: 'list copies', work: () => tombstonePurgedCopies({ ...required, reporter, blobRepo, after: copyAfter }) });
        copyAfter = copies.next;
        const cutoff = new Date(clock.nowMs() - DEFAULT_GC_GRACE_MS).toISOString();
        const candidates = await phase({ step: 'list due', work: () => dueBlobs({ ...required, cutoff, after }) });
        after = candidates.length === batchSize ? candidates.at(-1)! : '';
        const deletes = await eachIsolated({ items: candidates, reporter, step: 'delete', run: ({ item: sha256 }) =>
            runBlobGcDeletePass({ input: { workspaceId, sha256 }, deps: { blobRepo, journalRepo, clock, idGen, referenceProbes, mediaRepo } }) });
        const entries = await phase({ step: 'list journal', work: async () => entrySchema.array().parse(await journalRepo.list({ workspaceId })) });
        const failures = [...copies.failures, ...deletes, ...await eachIsolated({ items: entries, reporter, step: 'unlink', run: input => unlink({ ...input, reporter }) })];
        if (failures.length) throw failures[0].error;
    };
}
