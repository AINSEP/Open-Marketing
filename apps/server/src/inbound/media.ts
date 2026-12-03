/** Owner media browser routes. Authentication and origin checks run before this module. */
import { z } from 'zod';
import { chatImageMaxBytes, mediaDetailsSchema, mediaItemSchema, mediaPageSchema, mediaStatusSchema, pageQuerySchema, idSchema, parseBoundary, toolResultSchema } from '@open-marketing/contracts';
import type { CallContext, IdPort, MediaItem, Outcome } from '@open-marketing/contracts';
import type { Asset, MediaLibrary } from '@open-marketing/media-library';
import { localFailure } from '../composition/local-auth.js';
import type { HttpRequest, HttpResponse } from '../ports.js';
import type { OmTools } from '../om-tool-types.js';
import type { ChatMedia } from '../composition/catalog.js';

export type OwnerMedia = Pick<MediaLibrary, 'list' | 'readImage' | 'updateDetails' | 'restore' | 'purge'> & Partial<Pick<ChatMedia, 'readPublishedAttachment'>>;
type MediaInput = { request: HttpRequest; context: CallContext; media: OwnerMedia; tools?: OmTools; ids?: IdPort };

const listQuerySchema = z.strictObject({ limit: z.coerce.number().pipe(pageQuerySchema.shape.limit).optional(), cursor: idSchema.optional(), status: mediaStatusSchema.optional() });
const resourcePath = /^\/api\/media\/([^/]+)\/(content|details|trash|restore|purge)$/;

/** Project the canonical record; storage keys and digests stay on the server. */
export function mediaItem(required: { asset: Asset }): MediaItem {
    const { record } = required.asset;
    return mediaItemSchema.parse({ id: record.id, title: record.title, alt: record.alt, caption: record.caption, credit: record.credit,
        filename: record.originalFilename ?? null, contentType: record.source.contentType ?? null, width: record.width, height: record.height,
        origin: record.source.provenance?.kind ?? null, status: record.status, createdAt: record.createdAt, updatedAt: record.updatedAt });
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
/** Owner-only content. Documents are forced downloads with the immutable original name. */
async function content(required: MediaInput & { assetId: string }): Promise<HttpResponse> {
    const read = required.media.readPublishedAttachment ?? required.media.readImage;
    const loaded = await read({ context: required.context, assetId: required.assetId, maxBytes: chatImageMaxBytes, includeTrashed: true }, { signal: required.request.signal });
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
        case mediaActions.details: return saveDetails({ ...required, assetId: id.value });
        case mediaActions.trash: return trash({ ...required, assetId: id.value });
        case mediaActions.restore: return replyItem({ outcome: await required.media.restore(input, options) });
        case mediaActions.purge: return purge({ ...required, assetId: id.value });
        default: return { status: 405, body: localFailure({ code: 'invalid_input', message: 'Method unavailable for media' }) };
    }
}
function decodeSegment(required: { segment: string }): string {
    try { return decodeURIComponent(required.segment); } catch { return ''; }
}

export const mediaActions = {
    content: 'GET content',
    details: 'POST details',
    trash: 'POST trash',
    restore: 'POST restore',
    purge: 'POST purge',
} as const;
