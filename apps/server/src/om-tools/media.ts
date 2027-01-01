import { unsentRefusal } from './unsent-refusal.js';
import { chatDocumentMaxBytes, idSchema, localImportFailureText, pageQuerySchema, digestSchema, mediaDetailsSchema, mediaItemSchema, mediaStatusSchema, type CallContext, type Outcome } from '@open-marketing/contracts';
import { z } from 'zod';
import { DOCUMENT_CONTENT_TYPES, sniffContentType } from '@jini-ai/cms/media';
import type { ChatMedia } from '../composition/catalog.js';
import { localImportPath, type ReadLocalImport } from '../composition/local-import.js';
import { mediaItem } from '../inbound/media.js';
import type { createJiniLibraryFiles } from '@open-marketing/media-library';
import { assetImportRequestSchema, mediaFolderNameSchema, placementCropRequestSchema, provenanceLinkSchema, type Asset, type AssetPage, type MediaLibrary } from '@open-marketing/media-library';
import type { OmToolDefinition } from '../om-tool-types.js';
import { recheckMediaRemoval } from './media-removal-review.js';
import { serviceDefinition, workspaceItemReview } from './service-definition.js';

/** Thin wrappers over the injected public MediaLibrary; absent composition advertises no
 * callable media stubs. Provenance success is a JSON receipt instead of Outcome<void>.
 * @complexity O(1) calls; inputs and dispatcher outputs are bounded to 64 KiB.
 */
export type LocalMediaLibrary = MediaLibrary & Partial<Pick<ChatMedia, 'uploadAttachment'>
    & Pick<ReturnType<typeof createJiniLibraryFiles>, 'uploadLibraryFile'>>;

type LoadedLocalFile = { bytes: Uint8Array; name: string };
const documentExtensions = new Set([...Object.keys(DOCUMENT_CONTENT_TYPES), 'markdown', 'tsv']);

function localFileTypes(media: LocalMediaLibrary): string {
    if (media.uploadLibraryFile) return media.uploadAttachment ? 'image, video or document' : 'image or video';
    return media.uploadAttachment ? 'image or document' : 'image';
}

function storeLocalFile({ media, context, file }: { media: LocalMediaLibrary; context: CallContext; file: LoadedLocalFile }, options?: { signal?: AbortSignal }): Promise<Outcome<Asset>> {
    const contentType = sniffContentType({ bytes: file.bytes });
    const input = { context, bytes: file.bytes, filename: file.name, contentTypes: [contentType] };
    if (contentType.startsWith('image/')) return media.uploadImage(input, options);
    if (contentType.startsWith('video/')) {
        if (!media.uploadLibraryFile) return Promise.resolve({ ok: false, error: {
            code: 'invalid_input', message: localImportFailureText.videoUnavailable, retryable: false } });
        return media.uploadLibraryFile({ context, bytes: file.bytes, filename: file.name }, options);
    }
    const extension = file.name.toLowerCase().split('.').pop();
    if (media.uploadAttachment && extension && documentExtensions.has(extension)) {
        return media.uploadAttachment({ ...input, kind: 'document' }, options);
    }
    return Promise.resolve({ ok: false, error: { code: 'invalid_input', message: media.uploadLibraryFile ? localImportFailureText.video : localImportFailureText.document, retryable: false } });
}

function localMediaDefinitions({ media, read, maxBytes = chatDocumentMaxBytes }: { media: LocalMediaLibrary; read?: ReadLocalImport; maxBytes?: number }): OmToolDefinition[] {
    if (!read) return [];
    return [serviceDefinition({ name: 'media_import_file', capability: `Save a local ${localFileTypes(media)} to Media for use in chat.
Use when: You generated a file in this conversation’s working directory or the person named a local file to save. Save it to Media before making a link or preview.
Don't use when: The source is a web URL — use media_import_from_url.
Arguments: Give the file path in this conversation’s working directory, or the exact path the person gave you. Export pages as PDF or Markdown before importing.
Returns: The saved assetId and displayUrl. Use displayUrl for the chat link or image preview.
Side effects: Saves a private copy to Media.
Fails when: The file exceeds ${maxBytes} bytes (images also stop at 25 MiB), cannot be read, is outside your authority, or has an unsupported type.`,
        policy: 'write', schema: z.strictObject({ path: localImportPath }), async invoke({ context, value, signal }) {
            const loaded = await read({ context, ...value, maxBytes }, { signal });
            if (!loaded.ok) return loaded;
            const stored = await storeLocalFile({ media, context, file: loaded.value }, { signal });
            if (!stored.ok) return stored;
            const assetId = stored.value.record.id;
            return { ok: true, value: { assetId, displayUrl: '/api/media/' + encodeURIComponent(assetId) + '/content' } };
        } })];
}

export function mediaDefinitions(required: { media?: LocalMediaLibrary; readLocalImport?: ReadLocalImport; localImportMaxBytes?: number }) {
    const media = required.media;
    if (!media) return [];
    return [
        ...mediaCatalogDefinitions({ media }),
        ...localMediaDefinitions({ media, read: required.readLocalImport, maxBytes: required.localImportMaxBytes }),
        serviceDefinition({ name: 'media_import_from_url', bindOperationId: true, capability: `Save an image from a direct URL to the workspace Media library.
Use when: You have a direct image URL and documented rights and want to save a library copy with optional title and credit.
Don't use when: You already imported the file and just need to change its metadata — use om_media_update_details instead.
Arguments: Provide real provenance and rights evidence. Let the host assign the operation ID for assistant imports.
Returns: An object containing media and asset. Use media.id to refer to the saved item.
Side effects: Imports the file and stores its provenance and any supplied editorial details. It does not publish the image.
Fails when: The URL or provenance is invalid (invalid_input), or imported media is outside the workspace (forbidden)`, policy: 'write',
            schema: z.strictObject({ url: assetImportRequestSchema.shape.sourceUrl, allowLocal: assetImportRequestSchema.shape.allowLocal, operationId: idSchema.describe('Stable identifier bound by the host for assistant imports.'), provenance: assetImportRequestSchema.shape.provenance.partial({ operationId: true }).describe('Documented source and rights for importing and using this image.'),
                filename: z.string().max(256).optional().describe('Optional title for the imported image.'), alt: z.string().max(2000).optional().describe('Optional accessibility description.'), caption: z.string().max(2000).optional().describe('Optional display caption.'), credit: z.string().max(2000).optional().describe('Optional attribution text.') }),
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
        { ...serviceDefinition({ name: 'om_media_import', capability: `Import an image with recorded usage rights into the Media library.
Use when: You have a direct source URL, a stable operation ID and optionally a known file digest.
Don't use when: You want to add title, alt text or credit as part of the URL import — use media_import_from_url instead.
Arguments: Supply usage rights evidence and the same operation ID in the request and provenance. Provide expectedDigest if you know it.
Returns: The imported asset. Use record.id to reference it and blob.sha256 to identify its content.
Side effects: Stores or reuses the local image and records provenance. It does not create public access.
Fails when: The provenance or request is invalid (invalid_input) or the downloaded asset fails the expected digest check (conflict)`, policy: 'write', schema: z.strictObject({ request: assetImportRequestSchema.describe('Image source and rights evidence for the import.') }),
            invoke: ({ context, value, signal }) => media.importAsset({ context, ...value }, { signal }) }),
            search: { keywords: ['import image', 'save image from URL', 'media file', 'photo rights'],
                queries: ['Can you put this photo in the Library?', 'Add this media file to my workspace.'] } },
        { ...serviceDefinition({ name: 'om_media_crop', capability: `Create a placement crop while preserving the original image.
Use when: You want a crop for a supported placement, such as a square social image.
Don't use when: You only want to change the item's title or alt text — use om_media_update_details instead.
Arguments: Use the source asset ID from om_media_list and specify the registered placement and preset version.
Returns: A crop record with cropId and rendition linked to the original assetId.
Side effects: Stores a separate image rendition. The original stays intact.
Fails when: The item is not a supported image (invalid_input), the source is inaccessible (forbidden), or the rendition does not match the request (conflict)`, policy: 'write', schema: z.strictObject({ request: placementCropRequestSchema.describe('Source asset and the exact placement crop preset.') }),
            invoke: ({ context, value, signal }) => media.createCrop({ context, ...value }, { signal }) }),
            search: { keywords: ['resize image', 'framing', 'placement crop'],
                queries: ['Can you crop this image for the ad placement?', 'Can you reframe it and keep my original?'] } },
        { ...serviceDefinition({ name: 'om_media_record_provenance', capability: `Record an asset's source and usage rights in the workspace.
Use when: You want to attach evidence about where a media item came from or what uses are permitted.
Don't use when: You need to import an image and record its rights together — use om_media_import instead.
Arguments: Use the original operation ID and known rights information. Include assetId when linking the evidence to a saved item.
Returns: A recorded receipt with operationId. Use that ID to correlate the attribution record.
Side effects: Appends provenance evidence. It does not change the asset bytes or publish the file.
Fails when: Evidence is invalid (invalid_input) or attempts to overwrite an existing differing record (conflict)`, policy: 'write', schema: z.strictObject({ link: provenanceLinkSchema.describe('Provenance and optional associated asset ID.') }),
            invoke: async ({ context, value, signal }) => {
                const result = await media.recordProvenance({ context, ...value }, { signal });
                return result.ok ? { ok: true, value: { recorded: true, operationId: value.link.provenance.operationId } } : result;
            } }),
            search: { keywords: ['image source', 'credit', 'provenance'],
                queries: ['Can you record where this photo came from?', 'Add the source link for this asset.'] } },
    ];
}

/** The Library keeps a field that is left out, so a rename needs the title alone. */
const detailsChange = mediaDetailsSchema.partial()
    .refine(details => Object.values(details).some(value => value !== undefined), 'Change at least one field.')
    .describe('Editorial details to change on the asset.');
const mediaPreview = z.string().max(64);
const mediaCatalogItemSchema = z.strictObject({
    record: z.strictObject({ id: idSchema, workspaceId: idSchema, status: mediaStatusSchema, title: mediaPreview,
        originalFilename: mediaPreview.nullable(), folderId: mediaFolderNameSchema.nullable().optional(), createdAt: z.string().max(64), alt: mediaPreview, caption: mediaPreview, kind: z.enum(['image', 'video', 'audio', 'document', 'other']) }),
    blob: z.strictObject({ sha256: digestSchema }),
});
const mediaCatalogPageSchema = z.strictObject({ items: mediaCatalogItemSchema.array().max(100), cursor: idSchema.nullable() });

function mediaCatalogDefinitions({ media }: { media: MediaLibrary }): OmToolDefinition[] {
    const assetId = z.strictObject({ assetId: idSchema.describe('Media asset ID from the workspace library or Trash.') });
    const page = pageQuerySchema.extend({ limit: z.number().int().min(1).max(100).optional().describe('Maximum items per page. Defaults to 100.'),
        status: z.enum(['active', 'trash']).optional().describe('Which library view to search. Defaults to active.'), folder: mediaFolderNameSchema.optional().describe('Filter results by folder name.'), query: z.string().trim().max(200).optional().describe('Text to match against saved media names.') });
    return [
        { ...serviceDefinition({ name: 'om_media_list', capability: `Find images, videos and filed documents in Media or Trash.
Use when: You want to locate a library asset by folder or name or need its ID and digest.
Don't use when: You want to add an image from the web — use media_import_from_url instead.
Arguments: Active library is the default. Use status trash for deleted items. Continue with the same filters and returned cursor.
Returns: An items page with record and blob for every result. Use record.id for operations on the asset.
Side effects: None; read-only.
Fails when: The library page filters are invalid (invalid_input) or the read is cancelled (cancelled)`, policy: 'read',
            schema: page, outputSchema: mediaCatalogPageSchema, invoke: async ({ context, value: { limit = 100, status, ...query }, signal }) =>
                compactMediaPage({ result: await media.list({ context, query: { ...query, limit, status: status === 'trash' ? 'trashed' : 'active' } }, { signal }) }) }),
            search: { keywords: ['find PDF', 'filed library', 'photos', 'videos', 'media search'],
                queries: ['Find the PDF I filed in the library.', 'Where\'s the photo I uploaded to the Library?'] } },
        { ...serviceDefinition({ name: 'om_media_update_details', capability: `Change the saved title, alt text, caption and credit of one media item.
Use when: You want to rename an image or revise its descriptive text and attribution credit.
Don't use when: You need to change framing for an ad placement — use om_media_crop instead.
Arguments: Use assetId from om_media_list. Send only the fields to change; fields left out keep their saved values.
Returns: The updated media item with its ID and new details.
Side effects: Updates editorial metadata. Original file bytes stay intact.
Fails when: The item ID or editorial text fails validation (invalid_input), or the caller is out of scope (forbidden)`, policy: 'write',
            schema: assetId.extend({ details: detailsChange }), outputSchema: mediaItemSchema,
            invoke: async ({ context, value, signal }) => mediaReceipt({ result: await media.updateDetails({ context, ...value }, { signal }) }) }),
            search: { keywords: ['change caption', 'photo credit', 'alt text', 'rename image'],
                queries: ['Change the caption and credit on my photo.', 'Can you add alt text to this image?'] } },
        { ...serviceDefinition({ name: 'om_media_trash', capability: `Move one media item from the active library to Trash.
Use when: You want to remove a file from the library while keeping it restorable.
Don't use when: You want to delete an item already in Trash permanently — use om_media_purge instead.
Arguments: Pass the assetId from om_media_list and review the exact item name.
Returns: The updated media item. Check status to confirm the move.
Side effects: Moves the asset to Trash. It does not permanently erase its bytes.
Fails when: The asset ID is malformed (invalid_input) or the reviewed item cannot be found in the library (forbidden)`, policy: 'destructive', schema: assetId, outputSchema: mediaItemSchema,
            prepareReview: input => mediaRemovalReview({ ...input, media, title: 'Move this media to Trash?' }),
            invoke: async ({ context, value, signal, reviewedArguments }) => {
                const current = await recheckMediaRemoval({ media, context, ...value, signal, version: reviewedArguments?.fileVersion });
                return current.ok ? mediaReceipt({ result: await media.trash({ context, ...value }, { signal }) }) : unsentRefusal({ result: current });
            } }),
            search: { keywords: ['remove library file', 'move to trash', 'delete photo'],
                queries: ['Can you move this photo to Trash?', 'Take this file out of my Library.'] } },
        { ...serviceDefinition({ name: 'om_media_restore', capability: `Restore a trashed media item to the active library.
Use when: You want to recover a picture, video or document that was moved to Trash.
Don't use when: You need to see what's in Trash before choosing an item — use om_media_list instead.
Arguments: Find the assetId by listing media with status trash.
Returns: The restored media item with its record ID and status.
Side effects: Moves the file back to the active library. It does not make the item public.
Fails when: The restore targets an invalid ID (invalid_input) or the item cannot be restored in this workspace (forbidden)`, policy: 'write', schema: assetId, outputSchema: mediaItemSchema,
            invoke: async ({ context, value, signal }) => mediaReceipt({ result: await media.restore({ context, ...value }, { signal }) }) }),
            search: { keywords: ['restore photo', 'recover file', 'undo delete'],
                queries: ['Get that photo back out of the trash.', 'Can you recover the deleted video?'] } },
        { ...serviceDefinition({ name: 'om_media_purge', capability: `Permanently delete one media item from Trash.
Use when: You want to erase one specific trashed file after exact review.
Don't use when: You want to clear all reviewed Trash items together — use om_media_empty_trash instead.
Arguments: Get assetId from om_media_list with status trash. Revoke active public shares first.
Returns: An object with purged set to true on success.
Side effects: Permanently removes the reviewed item. Other Library and Trash records are retained.
Fails when: The item has an active share or cannot be deleted in its current state (conflict), or the ID is invalid (invalid_input)`, policy: 'destructive', schema: assetId,
            outputSchema: z.strictObject({ purged: z.literal(true) }),
            prepareReview: input => mediaRemovalReview({ ...input, media, title: 'Delete this media permanently?' }),
            invoke: async ({ context, value, signal, reviewedArguments }) => {
                const current = await recheckMediaRemoval({ media, context, ...value, signal, version: reviewedArguments?.fileVersion });
                if (!current.ok) return unsentRefusal({ result: current });
                const result = await media.purge({ context, ...value, ifVersion: current.value }, { signal });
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
    const review = workspaceItemReview({ title, name: record.title || record.originalFilename || 'Untitled media', kind: names[mediaKind({ record })] });
    return { ok: true as const, value: { ...review.value, fileVersion: record.version } };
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
