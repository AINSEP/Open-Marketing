import { addonFolderJsonMaxBytes, chatAttachmentSchema, digestSchema, idSchema, type CallContext } from '@open-marketing/contracts';
import { MediaConflictError, MediaValidationError, preserveMediaCreator } from '@jini-ai/cms/media';
import { canonicalMediaRecordSchema as mediaRecord, type JiniMediaDependencies } from '@open-marketing/media-library';
import type { CampaignSqlPort } from '@open-marketing/campaigns';
import { z } from 'zod';

export const packageRow = z.strictObject({ workspaceId: idSchema, name: chatAttachmentSchema.shape.name, size: z.number().int().positive().max(addonFolderJsonMaxBytes),
    packageKind: z.enum(['zip', 'files']), storageKey: z.string(), chatBatch: idSchema.optional() });

export async function insertPackageRow(required: MediaSql & { id: string; record: z.infer<typeof packageRow> }): Promise<void> {
    const { ownerId, workspaceId } = required.context.scope;
    await required.db.query({ text: "INSERT INTO server_media_record (owner_id,workspace_id,kind,record_key,payload) VALUES ($1,$2,'media',$3,$4)",
        values: [ownerId, workspaceId, required.id, JSON.stringify(required.record)] });
}

/** Atomically remove this selection's provisional records and renditions. Blobs stay digest-addressed. */
export async function rollbackChatRows(required: MediaSql & { batchId: string }): Promise<void> {
    const { ownerId, workspaceId } = required.context.scope;
    await required.db.query({ text: `WITH provisional AS MATERIALIZED (
        SELECT record_key FROM server_media_record WHERE owner_id=$1 AND workspace_id=$2 AND kind='media' AND json_extract(payload,'$.chatBatch')=$3
    ) DELETE FROM server_media_record WHERE owner_id=$1 AND workspace_id=$2 AND (
        (kind='media' AND record_key IN (SELECT record_key FROM provisional)) OR
        (kind='rendition' AND json_extract(payload,'$.assetId') IN (SELECT record_key FROM provisional)))`,
        values: [ownerId, workspaceId, required.batchId] });
}

const mediaIso = z.iso.datetime({ offset: true });
const mediaBlob = z.strictObject({ id: idSchema, workspaceId: idSchema, sha256: digestSchema, storageKey: z.string().max(1024),
    createdByPrincipal: idSchema, createdAt: mediaIso, status: z.enum(['active', 'tombstoned']), tombstonedAt: mediaIso.optional(), documentOwned: z.boolean().optional() });
const mediaRendition = z.strictObject({ id: idSchema, workspaceId: idSchema, assetId: idSchema, transformName: idSchema,
    version: z.number().int().positive(), storageKey: z.string().max(1024), sha256: digestSchema.optional(), createdAt: mediaIso });
const mediaTransform = z.strictObject({ id: idSchema, workspaceId: idSchema, name: idSchema, version: z.number().int().positive(),
    params: z.strictObject({ width: z.number().int().positive().max(8000).optional(), height: z.number().int().positive().max(8000).optional(),
        fit: z.enum(['cover', 'contain', 'fill', 'inside', 'outside']).optional(), format: z.enum(['jpeg', 'png', 'webp', 'gif']), quality: z.number().int().min(1).max(100).optional() }),
    owner: idSchema, createdAt: mediaIso });
type MediaKind = 'media' | 'blob' | 'rendition' | 'transform';
export type MediaSql = { db: CampaignSqlPort; context: CallContext };

/** Host persistence for Jini's four public repository ABIs; no parallel domain services.
 * Save callbacks use Jini's record ABI. The SQL helper validates every stored payload.
 * @complexity Indexed key reads; each SQL read returns at most one bounded batch.
 */
export function catalogMediaRepos(required: MediaSql & { batchId?: string; publishedOnly?: boolean }): Pick<JiniMediaDependencies, 'mediaRepo' | 'blobRepo' | 'renditionRepo' | 'transformRepo'> {
    const published = required.publishedOnly ? " AND json_extract(payload,'$.chatBatch') IS NULL" : "";
    const read = <T>(input: RowQuery<T>) => readMediaRows({ ...required, ...input,
        where: input.kind === 'media' ? "AND json_extract(payload,'$.packageKind') IS NULL " + (input.where ?? '') : input.where });
    return {
        mediaRepo: {
            async findById(input) { return (await read({ ...input, kind: 'media', schema: mediaRecord, where: 'AND record_key=$4' + published, values: [input.id] }))[0] ?? null; },
            async findBySlug(input) { return (await read({ ...input, kind: 'media', schema: mediaRecord, where: "AND json_extract(payload,'$.slug')=$4", values: [input.slug] }))[0] ?? null; },
            list: input => read({ ...input, kind: 'media', schema: mediaRecord, where: published }),
            async listPage({ workspaceId }, options) {
                const items = await read({ workspaceId, kind: 'media', schema: mediaRecord, where: published, page: { after: options?.cursor ?? '' } });
                return { items, nextCursor: items.length === batchSize ? items.at(-1)!.id : null };
            },
            // Ownership includes unpublished uploads. Jini requires every row sharing this hash.
            // Every owner counts, including provisional chat uploads and trashed media.
            listBySha256: ({ workspaceId, sha256 }) => read({ workspaceId, kind: 'media', schema: mediaRecord,
                where: "AND json_extract(payload,'$.source.sha256')=$4", values: [sha256] }),
            async save(record) {
                const previous = (await read({ kind: 'media', workspaceId: record.workspaceId, schema: mediaRecord, where: 'AND record_key=$4', values: [record.id] }))[0];
                if (previous && previous.source.sha256 !== record.source.sha256) throw new MediaConflictError({ message: 'Media source is immutable' });
                const next = previous ? preserveMediaCreator({ record, original: previous }) : record;
                const canonical = mediaRecord.parse(next);
                await saveMediaRow({ ...required, kind: 'media', key: record.id,
                    record: required.batchId && !previous ? { ...canonical, chatBatch: required.batchId } : canonical });
            },
            async saveIfVersion({ record, ifVersion }) {
                checkMediaWorkspace({ context: required.context, workspaceId: record.workspaceId });
                // Keep the provisional chat marker while comparing the persisted record and version in one write.
                const result = await required.db.query({ text: `UPDATE server_media_record
                    SET payload=json_patch($4,json_object('chatBatch',json_extract(payload,'$.chatBatch')))
                    WHERE owner_id=$1 AND workspace_id=$2 AND kind='media' AND record_key=$3
                    AND json_extract(payload,'$.version')=$5 AND json_extract(payload,'$.source.sha256')=$6 RETURNING record_key`,
                    values: [required.context.scope.ownerId, record.workspaceId, record.id, JSON.stringify(mediaRecord.parse(record)), ifVersion, record.source.sha256] });
                return { applied: result.rows.length === 1 };
            },
            removeTrashed: input => removeTrashedMedia({ ...required, ...input }),
            remove: input => removeMediaRows({ ...required, ...input, kind: 'media', where: 'AND record_key=$4', values: [input.id] }),
        },
        blobRepo: {
            async findByHash(input) { return (await read({ ...input, kind: 'blob', schema: mediaBlob, where: 'AND record_key=$4', values: [input.sha256] }))[0] ?? null; },
            list: input => read({ ...input, kind: 'blob', schema: mediaBlob }),
            save: record => saveMediaRow({ ...required, kind: 'blob', key: record.sha256, record: mediaBlob.parse(record) }),
            remove: input => removeMediaRows({ ...required, ...input, kind: 'blob', where: 'AND record_key=$4', values: [input.sha256] }),
        },
        renditionRepo: {
            listByAsset: input => read({ ...input, kind: 'rendition', schema: mediaRendition, where: "AND json_extract(payload,'$.assetId')=$4", values: [input.assetId] }),
            async findOne(input) { return (await read({ ...input, kind: 'rendition', schema: mediaRendition, where: 'AND record_key=$4', values: [JSON.stringify([input.assetId, input.transformName, input.version])] }))[0] ?? null; },
            save: record => saveMediaRow({ ...required, kind: 'rendition', key: JSON.stringify([record.assetId, record.transformName, record.version]), record: mediaRendition.parse(record) }),
            removeByAsset: input => removeMediaRows({ ...required, ...input, kind: 'rendition', where: "AND json_extract(payload,'$.assetId')=$4", values: [input.assetId] }),
        },
        transformRepo: {
            listByName: input => read({ ...input, kind: 'transform', schema: mediaTransform, where: "AND json_extract(payload,'$.name')=$4", values: [input.name] }),
            async findByNameVersion(input) { return (await read({ ...input, kind: 'transform', schema: mediaTransform, where: 'AND record_key=$4', values: [JSON.stringify([input.name, input.version])] }))[0] ?? null; },
            insert: record => saveMediaRow({ ...required, kind: 'transform', key: JSON.stringify([record.name, record.version]), record: mediaTransform.parse(record) }),
        },
    };
}

const batchSize = 100;
type RowQuery<T> = { kind: MediaKind; workspaceId: string; schema: z.ZodType<T>; where?: string; values?: unknown[]; page?: { after: string } };

/** Only fixed local SQL fragments reach this helper. A page reads one batch. Array contracts
 * (including shared-byte ownership and Office lists) require every match, in record key order.
 */
export async function readMediaRows<T>(required: MediaSql & RowQuery<T>): Promise<T[]> {
    checkMediaWorkspace(required);
    const values = [required.context.scope.ownerId, required.workspaceId, required.kind, ...required.values ?? []];
    const text = `SELECT record_key,json_remove(payload,'$.chatBatch') AS payload FROM server_media_record
        WHERE owner_id=$1 AND workspace_id=$2 AND kind=$3 ${required.where ?? ''} AND record_key>$${values.length + 1}
        ORDER BY record_key LIMIT ${batchSize}`;
    const items: T[] = [];
    let after = required.page?.after ?? '';
    for (;;) {
        const { rows } = await required.db.query({ text, values: [...values, after] });
        if (rows.length > batchSize) throw new MediaValidationError({ message: 'Invalid media batch size' });
        for (const row of rows) items.push(decodeRow(required, row));
        if (required.page || rows.length < batchSize) return items;
        after = z.string().min(1).parse(rows.at(-1)!.record_key);
    }
}

function decodeRow<T>({ schema, page }: RowQuery<T>, row: Record<string, unknown>): T {
    const payload = JSON.parse(z.string().max(100000).parse(row.payload));
    const item = schema.parse(payload);
    // The public cursor is a media ID. It must advance by exactly the stored SQL key.
    if (page && payload.id !== row.record_key) throw new MediaValidationError({ message: 'Media key mismatch' });
    return item;
}

function checkMediaWorkspace(required: { context: CallContext; workspaceId: string }): void {
    if (required.workspaceId !== required.context.scope.workspaceId) throw new MediaValidationError({ message: 'Media workspace differs from binding' });
}
/** Canonical records support Jini save semantics; transform identities are append-only in SQL.
 * @complexity O(1) indexed upsert. SQL errors propagate to the owning typed media boundary.
 */
async function saveMediaRow(required: MediaSql & { kind: MediaKind; key: string; record: { workspaceId: string; chatBatch?: string } }): Promise<void> {
    checkMediaWorkspace({ ...required, workspaceId: required.record.workspaceId });
    const update = required.kind === 'media' ? `CASE WHEN json_extract(server_media_record.payload,'$.chatBatch') IS NULL THEN excluded.payload
        ELSE json_set(excluded.payload,'$.chatBatch',json_extract(server_media_record.payload,'$.chatBatch')) END` : 'excluded.payload';
    // A provisional row is invisible to Library lists and digest lookup, but still protects its blob.
    const protectProvisional = required.kind === 'blob' ? `WHERE json_extract(excluded.payload,'$.status') != 'tombstoned' OR NOT EXISTS (
        SELECT 1 FROM server_media_record as attachment WHERE attachment.owner_id=$1 AND attachment.workspace_id=$2
        AND attachment.kind='media' AND json_extract(attachment.payload,'$.source.sha256')=$4
        AND json_extract(attachment.payload,'$.chatBatch') IS NOT NULL)` : '';
    const conflict = required.kind === 'transform' ? ''
        : `ON CONFLICT(owner_id,workspace_id,kind,record_key) DO UPDATE SET payload=${update} ${protectProvisional}`;
    await required.db.query({ text: `INSERT INTO server_media_record(owner_id,workspace_id,kind,record_key,payload) VALUES($1,$2,$3,$4,$5) ${conflict}`,
        values: [required.context.scope.ownerId, required.record.workspaceId, required.kind, required.key, JSON.stringify(required.record)] });
}
/** Evaluate the approved state once before deleting both the asset and any derived metadata. */
async function removeTrashedMedia(required: MediaSql & { workspaceId: string; id: string; ifVersion: number }): Promise<{ applied: boolean }> {
    checkMediaWorkspace(required);
    const result = await required.db.query({ text: `WITH approved AS MATERIALIZED (
        SELECT record_key FROM server_media_record WHERE owner_id=$1 AND workspace_id=$2 AND kind='media' AND record_key=$3
        AND json_extract(payload,'$.version')=$4 AND json_extract(payload,'$.status')='trashed'
        AND json_extract(payload,'$.chatBatch') IS NULL
    ) DELETE FROM server_media_record WHERE owner_id=$1 AND workspace_id=$2 AND (
        (kind='media' AND record_key IN (SELECT record_key FROM approved)) OR
        (kind='rendition' AND json_extract(payload,'$.assetId') IN (SELECT record_key FROM approved)))
    RETURNING kind`, values: [required.context.scope.ownerId, required.workspaceId, required.id, required.ifVersion] });
    return { applied: result.rows.some(row => row.kind === 'media') };
}

/** Jini upload compensation removes only canonical metadata; shared blobs are retained by its owner. */
async function removeMediaRows(required: MediaSql & { kind: Exclude<MediaKind, 'transform'>; workspaceId: string; where: string; values: unknown[] }): Promise<void> {
    checkMediaWorkspace(required);
    await required.db.query({ text: `DELETE FROM server_media_record WHERE owner_id=$1 AND workspace_id=$2 AND kind=$3 ${required.where}`,
        values: [required.context.scope.ownerId, required.workspaceId, required.kind, ...required.values] });
}
