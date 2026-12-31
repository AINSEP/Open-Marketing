/** Owner media browser routes. Authentication and origin checks run before this module. */
import { z } from 'zod';
import { MEDIA_MAX_UPLOAD_BYTES, decideMediaOriginalReply, inlineOriginalType } from '@jini-ai/cms/media';
import { parseRangeHeader } from '@jini-ai/http-kit/range';
import { addonAttachmentRefSchema, chatDocumentMaxBytes, chatImageMaxBytes, mediaDetailsSchema, mediaItemSchema, mediaPageSchema, mediaStatusSchema, pageQuerySchema, idSchema, parseBoundary, toolResultSchema } from '@open-marketing/contracts';
import type { CallContext, IdPort, MediaItem, Outcome } from '@open-marketing/contracts';
import type { Asset, MediaLibrary, createJiniLibraryFiles } from '@open-marketing/media-library';
import { localFailure } from '../composition/local-auth.js';
import type { HttpRequest, HttpResponse } from '../ports.js';
import type { OmTools } from '../om-tool-types.js';
import type { ChatMedia } from '../composition/catalog.js';

export type OwnerMedia = Pick<MediaLibrary, 'list' | 'readImage' | 'updateDetails' | 'restore' | 'purge'> & Partial<Pick<ChatMedia, 'readPublishedAttachment'> & ReturnType<typeof createJiniLibraryFiles>>;
type MediaInput = { request: HttpRequest; context: CallContext; media: OwnerMedia; tools?: OmTools; ids?: IdPort };

const listQuerySchema = z.strictObject({ limit: z.coerce.number().pipe(pageQuerySchema.shape.limit).optional(), cursor: idSchema.optional(), status: mediaStatusSchema.optional() });
const resourcePath = /^\/api\/media\/([^/]+)\/(content|poster|details|trash|restore|purge)$/;

/** Project the canonical record; storage keys and digests stay on the server. */
export function mediaItem(required: { asset: Asset }): MediaItem {
    const { record } = required.asset;
    return mediaItemSchema.parse({ id: record.id, title: record.title, alt: record.alt, caption: record.caption, credit: record.credit,
        filename: record.originalFilename ?? null, contentType: record.source.contentType ?? null, width: record.width, height: record.height,
        ...(record.folderId ? { folderId: record.folderId } : {}), origin: record.source.provenance?.kind ?? null, status: record.status, createdAt: record.createdAt, updatedAt: record.updatedAt });
}
function reply<T>(required: { outcome: Outcome<T> }): HttpResponse {
    if (required.outcome.ok) return { status: 200, body: required.outcome };
    const status = { invalid_input: 400, forbidden: 403, conflict: 409, limit_exceeded: 413 }[required.outcome.error.code as string] ?? 503;
    return { status, body: required.outcome };
}
function replyItem(required: { outcome: Outcome<Asset> }): HttpResponse {
    return reply({ outcome: required.outcome.ok ? { ok: true, value: mediaItem({ asset: required.outcome.value }) } : required.outcome });
}
/** One bounded page; the query comes from the URL, so numbers arrive as text. */
export async function listOwnerMedia(required: MediaInput): Promise<HttpResponse> {
    const query = parseBoundary({ schema: listQuerySchema, input: required.request.query ?? {} });
    if (!query.ok) return reply({ outcome: query });
    const page = await required.media.list({ context: required.context, query: { limit: query.value.limit ?? 100, ...query.value } }, { signal: required.request.signal });
    if (!page.ok) return reply({ outcome: page });
    return reply({ outcome: { ok: true, value: mediaPageSchema.parse({ items: page.value.items.map(asset => mediaItem({ asset })), cursor: page.value.cursor }) } });
}
const base64Limit = 4 * Math.ceil(MEDIA_MAX_UPLOAD_BYTES / 3);
export const libraryUploadBodyLimit = base64Limit + 32768;
const uploadSchema = z.strictObject({ filename: addonAttachmentRefSchema.shape.name,
    alt: mediaDetailsSchema.shape.alt.optional(), dataBase64: z.string().min(4).max(base64Limit)
        .refine(value => value.length % 4 === 0 && !/[^A-Za-z0-9+/=]/.test(value)) });

/** Admin supplies base64. Admit only bounded uploads and resolve their MIME in the media port. */
export async function uploadOwnerMedia(required: MediaInput): Promise<HttpResponse> {
    const upload = required.media.uploadLibraryFile;
    if (!upload) return reply({ outcome: localFailure({ message: 'Media upload unavailable' }) });
    const body = await required.request.readBody?.({});
    if (body && !body.ok) return reply({ outcome: body });
    const input = parseBoundary({ schema: uploadSchema, input: body ? body.value : required.request.body });
    if (!input.ok) return reply({ outcome: input });
    const bytes = Buffer.from(input.value.dataBase64, 'base64');
    if (bytes.toString('base64') !== input.value.dataBase64) {
        return reply({ outcome: localFailure({ code: 'invalid_input', message: 'Invalid media encoding' }) });
    }
    return replyItem({ outcome: await upload({ context: required.context, filename: input.value.filename, alt: input.value.alt, bytes },
        { signal: required.request.signal }) });
}

function originalReply(required: { bytes: Uint8Array; contentType: string; rangeHeader?: string }): HttpResponse {
    const type = inlineOriginalType({ sniffed: required.contentType });
    const result = decideMediaOriginalReply({ deps: { parseRangeHeader }, bytes: required.bytes, rangeHeader: required.rangeHeader, type });
    return { status: result.status, headers: Object.fromEntries(result.headers.map(([name, value]) => [name.toLowerCase(), value])), contentType: type.safe, body: result.body ?? undefined };
}

/** Owner-only content. Documents are forced downloads with the immutable original name. */
async function content(required: MediaInput & { assetId: string; poster?: boolean }): Promise<HttpResponse> {
    const { context, assetId, poster, request } = required;
    const file = await required.media.readLibraryFile?.({ context, assetId, poster }, { signal: request.signal });
    if (file?.ok) return originalReply({ ...file.value, rangeHeader: request.headers?.range });
    if (poster) return { status: 404, body: localFailure({ code: 'forbidden', message: 'Poster unavailable' }) };
    const read = required.media.readPublishedAttachment ?? required.media.readImage;
    const maxBytes = required.media.readPublishedAttachment ? chatDocumentMaxBytes : chatImageMaxBytes;
    const loaded = await read({ context, assetId, maxBytes, includeTrashed: true }, { signal: request.signal });
    if (!loaded.ok) return { status: 404, body: localFailure({ code: 'forbidden', message: 'Attachment unavailable' }) };
    const { record } = loaded.value.asset;
    const document = record.kind === 'document';
    const filename = encodeURIComponent((record.originalFilename ?? 'document').toWellFormed()).replace(/['()*]/g, character => '%' + character.charCodeAt(0).toString(16));
    return { status: 200, body: Buffer.from(loaded.value.bytes), contentType: record.source.contentType ?? 'application/octet-stream',
        headers: { 'cache-control': document ? 'private, no-store' : 'private, max-age=3600', 'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; sandbox", ...(document ? { 'content-disposition': "attachment; filename*=UTF-8''" + filename } : {}) } };
}
async function saveDetails(required: MediaInput & { assetId: string }): Promise<HttpResponse> {
    const body = await required.request.readBody?.({});
    if (body && !body.ok) return reply({ outcome: body });
    const details = parseBoundary({ schema: mediaDetailsSchema, input: body ? body.value : required.request.body });
    if (!details.ok) return reply({ outcome: details });
    return replyItem({ outcome: await required.media.updateDetails({ context: required.context, assetId: required.assetId, details: details.value }, { signal: required.request.signal }) });
}
async function purge(required: MediaInput & { assetId: string }): Promise<HttpResponse> {
    const result = await required.media.purge({ context: required.context, assetId: required.assetId }, { signal: required.request.signal });
    return reply({ outcome: result.ok ? { ok: true, value: { purged: true } } : result });
}
/** The retained Trash route is an alias for the same catalog request and approval card. */
async function trash(required: MediaInput & { assetId: string }): Promise<HttpResponse> {
    if (!required.tools || !required.ids) return reply({ outcome: localFailure({ message: 'Media catalog unavailable' }) });
    const body = await required.request.readBody?.({});
    if (body && !body.ok) return reply({ outcome: body });
    const parsed = parseBoundary({ schema: z.strictObject({ operationId: idSchema.optional() }), input: (body ? body.value : required.request.body) ?? {} });
    if (!parsed.ok) return reply({ outcome: parsed });
    const outcome = await required.tools.dispatch({ context: required.context, signal: required.request.signal,
        call: { name: 'om_media_trash', input: { assetId: required.assetId }, operationId: parsed.value.operationId ?? required.ids.next({}) } });
    return reply({ outcome: outcome.ok ? parseBoundary({ schema: toolResultSchema, input: outcome.value }) : outcome });
}

/** Route one asset action. Unknown shapes get a plain refusal, never a partial effect. */
export async function ownerMediaResource(required: MediaInput): Promise<HttpResponse> {
    const match = resourcePath.exec(required.request.path);
    const id = match ? parseBoundary({ schema: idSchema, input: decodeSegment({ segment: match[1] }) }) : null;
    if (!match || !id?.ok) return { status: 400, body: localFailure({ code: 'invalid_input', message: 'Invalid media request' }) };
    const input = { context: required.context, assetId: id.value };
    const options = { signal: required.request.signal };
    switch (required.request.method + ' ' + match[2]) {
        case mediaActions.content: return content({ ...required, assetId: id.value });
        case mediaActions.poster: return content({ ...required, assetId: id.value, poster: true });
        case mediaActions.details: return saveDetails({ ...required, assetId: id.value });
        case mediaActions.trash: return trash({ ...required, assetId: id.value });
        case mediaActions.restore: return replyItem({ outcome: await required.media.restore(input, options) });
        case mediaActions.purge: return purge({ ...required, assetId: id.value });
        default: return { status: 405, body: localFailure({ code: 'invalid_input', message: 'Method unavailable for media' }) };
    }
}
function decodeSegment(required: { segment: string }): string {
    try { return decodeURIComponent(required.segment); } catch { /* Malformed escapes cannot identify a media resource. */ return ''; }
}

export const mediaActions = {
    content: 'GET content',
    poster: 'GET poster',
    details: 'POST details',
    trash: 'POST trash',
    restore: 'POST restore',
    purge: 'POST purge',
} as const;
