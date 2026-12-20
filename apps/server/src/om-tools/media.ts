import { idSchema, pageQuerySchema, digestSchema, mediaDetailsSchema, mediaItemSchema, mediaStatusSchema, type CallContext, type Outcome } from '@open-marketing/contracts';
import { z } from 'zod';
import { mediaItem } from '../inbound/media.js';
import { assetImportRequestSchema, mediaFolderNameSchema, placementCropRequestSchema, provenanceLinkSchema, type Asset, type AssetPage, type MediaLibrary } from '@open-marketing/media-library';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition, workspaceItemReview } from './service-definition.js';

/** Thin wrappers over the injected public MediaLibrary; absent composition advertises no
 * callable media stubs. Provenance success is a JSON receipt instead of Outcome<void>.
 * @complexity O(1) calls; inputs and dispatcher outputs are bounded to 64 KiB.
 */
export function mediaDefinitions(required: { media?: MediaLibrary }) {
    const media = required.media;
    if (!media) return [];
    return [
        ...mediaCatalogDefinitions({ media }),
        serviceDefinition({ name: 'media_import_from_url', bindOperationId: true, capability: 'Import an image CDN URL with rights provenance and optional editorial details. The host assigns the assistant operation ID. Never invent rights. Returns media.id after guarded import', policy: 'write',
            schema: z.strictObject({ url: assetImportRequestSchema.shape.sourceUrl, allowLocal: z.boolean().optional(), operationId: idSchema, provenance: assetImportRequestSchema.shape.provenance.partial({ operationId: true }),
                filename: z.string().max(256).optional(), alt: z.string().max(2000).optional(), caption: z.string().max(2000).optional(), credit: z.string().max(2000).optional() }),
            invoke: async ({ context, value, signal }) => {
                const provenance = { ...value.provenance, operationId: context.principal.kind === 'agent'
                    ? value.operationId : value.provenance.operationId ?? value.operationId };
                const imported = await media.importAsset({ context, request: { sourceUrl: value.url, allowLocal: value.allowLocal, operationId: value.operationId, provenance } }, { signal });
                if (!imported.ok) return imported;
                const details = { ...(value.filename ? { title: value.filename } : {}), ...(value.alt ? { alt: value.alt } : {}),
                    ...(value.caption ? { caption: value.caption } : {}), ...(value.credit ? { credit: value.credit } : {}) };
                const updated = await media.updateDetails({ context, assetId: imported.value.record.id, details }, { signal });
                return updated.ok ? { ok: true, value: { media: { ...updated.value.record, sha256: updated.value.blob.sha256 }, asset: updated.value } } : updated;
            } }),
        { ...serviceDefinition({ name: 'om_media_import', capability: 'Add a file to your media library. Provide usage rights and the expected digest', policy: 'write', schema: z.strictObject({ request: assetImportRequestSchema }),
            invoke: ({ context, value, signal }) => media.importAsset({ context, ...value }, { signal }) }),
            search: { keywords: ['upload photo', 'import video', 'media file'],
                queries: ['Can you put this photo in the Library?', 'Add this media file to my workspace.'] } },
        { ...serviceDefinition({ name: 'om_media_crop', capability: 'Crop an image for a placement while keeping the original', policy: 'write', schema: z.strictObject({ request: placementCropRequestSchema }),
            invoke: ({ context, value, signal }) => media.createCrop({ context, ...value }, { signal }) }),
            search: { keywords: ['resize image', 'framing', 'placement crop'],
                queries: ['Can you crop this image for the ad placement?', 'Can you reframe it and keep my original?'] } },
        { ...serviceDefinition({ name: 'om_media_record_provenance', capability: 'Record where a media file came from', policy: 'write', schema: z.strictObject({ link: provenanceLinkSchema }),
            invoke: async ({ context, value, signal }) => {
                const result = await media.recordProvenance({ context, ...value }, { signal });
                return result.ok ? { ok: true, value: { recorded: true, operationId: value.link.provenance.operationId } } : result;
            } }),
            search: { keywords: ['image source', 'credit', 'provenance'],
                queries: ['Can you record where this photo came from?', 'Add the source link for this asset.'] } },
    ];
}

const mediaPreview = z.string().max(64);
const mediaCatalogItemSchema = z.strictObject({
    record: z.strictObject({ id: idSchema, workspaceId: idSchema, status: mediaStatusSchema, title: mediaPreview,
        originalFilename: mediaPreview.nullable(), folderId: mediaFolderNameSchema.nullable().optional(), createdAt: z.string().max(64), alt: mediaPreview, caption: mediaPreview, kind: z.enum(['image', 'video', 'audio', 'document', 'other']) }),
    blob: z.strictObject({ sha256: digestSchema }),
});
const mediaCatalogPageSchema = z.strictObject({ items: mediaCatalogItemSchema.array().max(25), cursor: idSchema.nullable() });

function mediaCatalogDefinitions({ media }: { media: MediaLibrary }): OmToolDefinition[] {
    const assetId = z.strictObject({ assetId: idSchema });
    const page = pageQuerySchema.extend({ limit: z.number().int().min(1).max(25).optional(),
        status: z.enum(['active', 'trash']).optional(), folder: mediaFolderNameSchema.optional(), query: z.string().trim().max(200).optional() });
    return [
        { ...serviceDefinition({ name: 'om_media_list', capability: 'Find images, videos and filed PDF documents in Library or Trash. Filter by folder or search by name. Continue with the same filters and cursor', policy: 'read',
            schema: page, outputSchema: mediaCatalogPageSchema, invoke: async ({ context, value: { limit = 25, status, ...query }, signal }) =>
                compactMediaPage({ result: await media.list({ context, query: { ...query, limit, status: status === 'trash' ? 'trashed' : 'active' } }, { signal }) }) }),
            search: { keywords: ['find PDF', 'filed library', 'photos', 'videos', 'media search'],
                queries: ['Find the PDF I filed in the library.', 'Where\'s the photo I uploaded to the Library?'] } },
        { ...serviceDefinition({ name: 'om_media_update_details', capability: 'Save the title, alt text, caption and credit', policy: 'write',
            schema: assetId.extend({ details: mediaDetailsSchema }), outputSchema: mediaItemSchema,
            invoke: async ({ context, value, signal }) => mediaReceipt({ result: await media.updateDetails({ context, ...value }, { signal }) }) }),
            search: { keywords: ['change caption', 'photo credit', 'alt text', 'rename image'],
                queries: ['Change the caption and credit on my photo.', 'Can you add alt text to this image?'] } },
        { ...serviceDefinition({ name: 'om_media_trash', capability: 'Move a media asset to Trash', policy: 'destructive', schema: assetId, outputSchema: mediaItemSchema,
            prepareReview: input => mediaRemovalReview({ ...input, media, title: 'Move this media to Trash?' }),
            invoke: async ({ context, value, signal }) => mediaReceipt({ result: await media.trash({ context, ...value }, { signal }) }) }),
            search: { keywords: ['remove library file', 'move to trash', 'delete photo'],
                queries: ['Can you move this photo to Trash?', 'Take this file out of my Library.'] } },
        { ...serviceDefinition({ name: 'om_media_restore', capability: 'Bring an item back from Trash to your Library', policy: 'write', schema: assetId, outputSchema: mediaItemSchema,
            invoke: async ({ context, value, signal }) => mediaReceipt({ result: await media.restore({ context, ...value }, { signal }) }) }),
            search: { keywords: ['restore photo', 'recover file', 'undo delete'],
                queries: ['Get that photo back out of the trash.', 'Can you recover the deleted video?'] } },
        { ...serviceDefinition({ name: 'om_media_purge', capability: 'Delete a trashed media asset forever', policy: 'destructive', schema: assetId,
            outputSchema: z.strictObject({ purged: z.literal(true) }),
            prepareReview: input => mediaRemovalReview({ ...input, media, title: 'Delete this media permanently?' }),
            invoke: async ({ context, value, signal }) => {
                const result = await media.purge({ context, ...value }, { signal });
                return result.ok ? { ok: true, value: { purged: true } } : result;
            } }),
            search: { keywords: ['delete forever', 'purge one file', 'trashed asset'],
                queries: ['Can you permanently delete this trashed photo?', 'Remove this one file from Trash for good.'] } },
    ];
}

async function mediaRemovalReview({ media, context, value, signal, title }: {
    media: MediaLibrary; context: CallContext; value: { assetId: string }; signal?: AbortSignal; title: string;
}) {
    const result = await media.get({ context, ...value }, { signal });
    if (!result.ok) return result;
    const { record } = result.value;
    const names = { image: 'Image', video: 'Video', audio: 'Audio', document: 'Document', other: 'Media' };
    return workspaceItemReview({ title, name: record.title || record.originalFilename || 'Untitled media', kind: names[mediaKind({ record })] });
}

function mediaReceipt({ result }: { result: Outcome<Asset> }): Outcome<unknown> {
    return result.ok ? { ok: true, value: mediaItem({ asset: result.value }) } : result;
}

function mediaKind({ record }: Pick<Asset, 'record'>): z.infer<typeof mediaCatalogItemSchema>['record']['kind'] {
    if (record.kind === 'document') return 'document';
    const [type] = (record.source.contentType ?? '').split('/', 1);
    return type === 'image' || type === 'video' || type === 'audio' ? type : 'other';
}

/** Keep IDs and digests exact. A short page still continues after the last emitted ID. */
function compactMediaPage({ result }: { result: Outcome<AssetPage> }): Outcome<unknown> {
    if (!result.ok) return result;
    const items: z.infer<typeof mediaCatalogItemSchema>[] = [];
    let bytes = 0;
    for (const { record, blob } of result.value.items) {
        const item = { record: { id: record.id, workspaceId: record.workspaceId, status: record.status, title: record.title.slice(0, 64),
            originalFilename: record.originalFilename?.slice(0, 64) ?? null,
            ...(record.folderId === undefined ? {} : { folderId: record.folderId }),
            createdAt: record.createdAt, alt: record.alt.slice(0, 64), caption: record.caption.slice(0, 64), kind: mediaKind({ record }) },
            blob: { sha256: blob.sha256 } };
        bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
        if (bytes > 60000) return { ok: true, value: { items, cursor: items.at(-1)!.record.id } };
        items.push(item);
    }
    return { ok: true, value: { items, cursor: result.value.cursor } };
}
