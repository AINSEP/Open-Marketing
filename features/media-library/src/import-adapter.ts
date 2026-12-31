import { createHash } from 'node:crypto';
import { z } from 'zod';
import { sniffContentType, withSha256Lock } from '@jini-ai/cms/media';
import { buildImportFilename, fetchImage, validateImageBytes, MediaImportValidationError } from '@jini-ai/cms/media/import';
import type { MediaProvenance } from '@jini-ai/cms/media';
import type { FetchImageRequired } from '@jini-ai/cms/media/import';
import { chatAttachmentSchema, chatDocumentExtension, chatDocumentMaxBytes, chatImageMaxBytes, parseBoundary } from '@open-marketing/contracts';
import type { CallContext, CallOptions, Outcome, Scope, ObserverPort } from '@open-marketing/contracts';
import type { GuardedAssetImportPort, ImageInspectionPort, JiniMediaDependencies } from './ports.js';
import type { AssetImportRequest, ImageInspectionLimits, ImportedAsset } from './types.js';
import { boundary, causeMessage, MediaBoundaryFailure } from './boundary.js';
import { createJiniBlobStore } from './blob-adapter.js';
import { createJiniMediaAdapter } from './jini-media.js';
import { DEFAULT_IMAGE_LIMITS, IMAGE_CONTENT_TYPES, imageLimitsSchema, inspectBounded } from './image-inspection.js';
import { uploadCanonical } from './import-upload.js';
import { checkContext, fail, importSchema, localMediaHost, success } from './validation.js';

/** The server supplies Jini's guarded egress and a bounded codec; this feature constructs neither. */
export type JiniAssetImportDependencies = { scope: Scope; dependencies: JiniMediaDependencies; inspection: ImageInspectionPort;
  httpClient: FetchImageRequired['httpClient']; outboundGuard: FetchImageRequired['outboundGuard']; localClient?(required: { url: URL; host: string }): FetchImageRequired['httpClient'] };
type ImportOptions = { observer?: ObserverPort; maxBytes?: number; timeoutMs?: number; imageLimits?: ImageInspectionLimits };
const uploadFile = z.object({ bytes: z.instanceof(Uint8Array).refine(bytes => bytes.byteLength > 0),
  filename: chatAttachmentSchema.shape.name });
// Documents derive their type from the validated filename and bytes in uploadCanonical.
const uploadSchema = z.discriminatedUnion('kind', [
  uploadFile.extend({ kind: z.literal('document') }),
  uploadFile.extend({ kind: z.literal('media').optional(), contentTypes: z.array(z.enum(IMAGE_CONTENT_TYPES)).min(1).max(5) }),
]);
const configurationSchema = z.strictObject({ maxBytes: z.number().int().min(1).max(25_000_000), timeoutMs: z.number().int().min(1).max(20_000) });
const responseSchema = z.object({ status: z.number().int().min(100).max(599), headers: z.record(z.string().max(256), z.string().max(8192)),
  bodyText: z.string().max(75_000_000), bodyBytes: z.instanceof(Uint8Array).optional(), bodyTruncated: z.boolean().optional(),
  bodyBytesTruncated: z.boolean().optional(), finalUrl: z.url().max(2048).optional() });

/** Public Jini fetch/validate/upload adapter. One guarded request, no blind retry, scoped digest dedupe.
 * The guard MUST enforce DNS/IP/peer pinning and every redirect hop; raw/preflight-only bindings are invalid.
 * Existing content is checked without network access. New content is inspected before any storage write.
 * @complexity O(bytes + decoded pixels + workspace assets), max 25 MB, 20s egress deadline; upstream list is unpaginated.
 * @example createJiniGuardedAssetImport({ scope, dependencies, httpClient, outboundGuard, inspection })
 */
export function createJiniGuardedAssetImport(required: JiniAssetImportDependencies, optional?: ImportOptions): GuardedAssetImportPort {
  return {
    async upload(input, options) {
      const context = checkContext({ context: input.context, scope: required.scope, options });
      if (!context.ok) return context;
      const parsed = parseBoundary({ schema: uploadSchema, input });
      if (!parsed.ok) return parsed;
      const maxBytes = parsed.value.kind === 'document' ? chatDocumentMaxBytes : chatImageMaxBytes;
      if (parsed.value.bytes.byteLength > maxBytes) return fail({ code: 'limit_exceeded', message: 'Attachment exceeds the upload size limit' });
      return boundary({ context: input.context, operation: 'media.upload.guarded', run: async () => {
        const bytes = parsed.value.bytes.slice();
        const digest = createHash('sha256').update(bytes).digest('hex');
        return withSha256Lock({ key: `om-import:${JSON.stringify([required.scope, digest])}`, criticalSection: async () => {
          const { filename, kind } = parsed.value;
          if (kind !== 'document') return admitImage({ ...required, context: input.context, ...parsed.value, kind, bytes, options,
            imageLimits: DEFAULT_IMAGE_LIMITS }, optional);
          // DOS executables and interpreter headers can start with valid UTF-8.
          if (!chatDocumentExtension.test(filename) || /^(MZ|#!|\uFEFF#!)/u.test(Buffer.from(bytes.subarray(0, 5)).toString('utf8'))) {
            return fail({ code: 'invalid_input', message: 'Unsupported document format' });
          }
          return uploadCanonical({ context: input.context, deps: required.dependencies, bytes, kind, filename, options }, optional);
        } });
      } }, optional);
    },
    async import(input, options) {
      const context = checkContext({ context: input.context, scope: required.scope, options });
      if (!context.ok) return context;
      const request = parseBoundary({ schema: importSchema, input: input.request });
      if (!request.ok) return request;
      const config = parseBoundary({ schema: configurationSchema, input: { maxBytes: optional?.maxBytes ?? 10_000_000, timeoutMs: optional?.timeoutMs ?? 20_000 } });
      if (!config.ok) return config;
      const limits = parseBoundary({ schema: imageLimitsSchema, input: optional?.imageLimits ?? DEFAULT_IMAGE_LIMITS });
      if (!limits.ok) return limits;
      return boundary({ context: input.context, operation: 'media.import.guarded', run: async () => {
        return withSha256Lock({ key: `om-import:${JSON.stringify([required.scope, request.value.expectedDigest ?? request.value.sourceUrl])}`, criticalSection: async () => {
          return importCanonical({ ...required, context: input.context, request: request.value, options, ...config.value, imageLimits: limits.value }, optional);
        } });
      } }, optional);
    },
  };
}

type ImportCall = JiniAssetImportDependencies & { context: CallContext; request: AssetImportRequest; options?: CallOptions; maxBytes: number; timeoutMs: number; imageLimits: ImageInspectionLimits };
/** Lock scope covers dedupe and upload; Jini's upload lock uses a separate key. @complexity O(bytes + workspace assets). */
async function importCanonical(required: ImportCall, optional?: ImportOptions): Promise<Outcome<ImportedAsset>> {
  const media = createJiniMediaAdapter({ scope: required.scope, dependencies: required.dependencies });
  const existing = required.request.expectedDigest ? await media.findByDigest({ context: required.context, contentDigest: required.request.expectedDigest }, required.options) : success({ value: null });
  if (!existing.ok) return existing;
  if (existing.value) return inspectExisting({ ...required, asset: existing.value });
  const fetched = await Promise.resolve().then(() => fetchCanonicalImage(required)).catch(error => {
    if (!(error instanceof MediaImportValidationError)) throw error;
    throw new MediaBoundaryFailure({ error: { code: 'invalid_input', message: causeMessage({ error }), retryable: false } });
  });
  const bytes = fetched.bytes.slice();
  if (required.request.expectedDigest && createHash('sha256').update(bytes).digest('hex') !== required.request.expectedDigest) return fail({ code: 'conflict', message: 'Import digest mismatch' });
  const admit = () => admitImage({ ...required, bytes, contentTypes: IMAGE_CONTENT_TYPES,
    filename: buildImportFilename({ url: fetched.url, contentType: fetched.contentType }), origin: { kind: 'url', url: fetched.url.href } }, optional);
  const asset = required.request.expectedDigest ? await admit() : await withSha256Lock({
    key: `om-import:${JSON.stringify([required.scope, createHash('sha256').update(bytes).digest('hex')])}`, criticalSection: admit });
  if (!asset.ok) return asset;
  return success({ value: { ...asset.value, provenance: required.request.provenance } });
}
/** Both URL imports and direct uploads share inspection, digest dedupe and canonical publication.
 * Caller holds the scope/digest lock; no storage write occurs before byte/decoded-format admission.
 * @complexity O(bytes + decoded pixels + workspace assets); one bounded image, at most 1,000 assets.
 */
async function admitImage(required: Pick<ImportCall, 'scope' | 'dependencies' | 'inspection' | 'context' | 'options' | 'imageLimits'> & {
  bytes: Uint8Array; filename: string; contentTypes: readonly string[]; kind?: 'media'; origin?: MediaProvenance }, optional?: ImportOptions): Promise<Outcome<ImportedAsset>> {
  const { context, bytes, kind, options, origin } = required;
  const contentType = sniffContentType({ bytes: required.bytes });
  if (!required.contentTypes.includes(contentType)) return fail({ code: 'invalid_input', message: 'Unsupported image format' });
  const inspected = await inspectBounded({ ...required, contentType, limits: required.imageLimits });
  if (!inspected.ok) return inspected;
  const media = createJiniMediaAdapter({ scope: required.scope, dependencies: required.dependencies });
  const existing = kind ? success({ value: null }) : await media.findByDigest({ context, contentDigest: createHash('sha256').update(bytes).digest('hex') }, options);
  if (!existing.ok) return existing;
  if (existing.value) return success({ value: existing.value });
  return uploadCanonical({ context: required.context, deps: required.dependencies, bytes: required.bytes, contentType,
    filename: required.filename, options: required.options, origin }, optional);
}
/** Even direct importer dedupe validates stored bytes/dimensions; known media is never blindly re-fetched. */
async function inspectExisting(required: ImportCall & { asset: ImportedAsset }): Promise<Outcome<ImportedAsset>> {
  const blobs = createJiniBlobStore({ scope: required.scope, store: required.dependencies.blobStore });
  const bytes = await blobs.read({ context: required.context, storageKey: required.asset.blob.storageKey }, required.options);
  if (!bytes.ok) return bytes;
  if (bytes.value.byteLength > required.maxBytes) return fail({ code: 'limit_exceeded', message: 'Existing asset exceeds import byte limit' });
  const inspected = await inspectBounded({ ...required, bytes: bytes.value, contentType: sniffContentType({ bytes: bytes.value }), limits: required.imageLimits });
  if (!inspected.ok) return inspected;
  return success({ value: { ...required.asset, provenance: required.request.provenance } });
}

function fetchCanonicalImage(required: ImportCall) {
  const url = new URL(required.request.sourceUrl);
  const host = localMediaHost({ url });
  const allowedContentTypes = new Set<string>(IMAGE_CONTENT_TYPES);
  const sniffer = { sniff: sniffContentType };
  const outboundGuard = guardedTransport(required);
  if (!host) return fetchImage({ url: url.href, httpClient: required.httpClient, outboundGuard,
    maxBytes: required.maxBytes, allowedContentTypes, sniffer }, { timeoutMs: required.timeoutMs });
  if (required.context.principal.kind !== 'owner' || !required.request.allowLocal || !required.localClient) {
    throw new MediaBoundaryFailure({ error: { code: 'forbidden', message: 'Image source blocked by outbound policy', retryable: false } });
  }
  const httpClient = required.localClient({ url, host });
  return outboundGuard.send({ httpClient, request: { url: url.href, method: 'GET', headers: { Accept: [...allowedContentTypes].join(', ') },
    timeoutMs: required.timeoutMs, maxResponseBytes: required.maxBytes } }).then(reply => {
    const bytes = reply.bodyBytes;
    if (!bytes) throw new MediaImportValidationError({ message: 'Local image response did not contain bytes' });
    const contentType = validateImageBytes({ source: url, bytes, maxBytes: required.maxBytes,
      bytesTruncated: reply.bodyBytesTruncated ?? reply.bodyTruncated === true, allowedContentTypes, sniffer });
    return { bytes, contentType, url: new URL(url.origin + url.pathname) };
  });
}

/** Preserve scope correlation/abort/deadline at the sole egress path and schema-check tainted replies.
 * The injected guard, not URL string inspection, owns connect-time SSRF and redirect enforcement.
 */
function guardedTransport(required: ImportCall): FetchImageRequired['outboundGuard'] {
  return { async send(input) {
    const context = checkContext({ context: required.context, options: required.options });
    if (!context.ok) throw new MediaBoundaryFailure({ error: context.error });
    const request = { ...input.request, signal: required.options?.signal, totalDeadlineMs: required.timeoutMs,
      headers: { ...input.request.headers, 'x-correlation-id': required.context.correlationId, 'x-trace-id': required.context.traceId,
        ...(required.context.runId ? { 'x-run-id': required.context.runId } : {}) } };
    const response = await required.outboundGuard.send({ ...input, request }).catch(error => {
      // The injected platform guard names its policy refusal; opaque transport failures stay uncertain.
      if (!(error instanceof Error) || error.name !== 'EgressRefusedError') throw error;
      throw new MediaBoundaryFailure({ error: { code: 'forbidden', message: 'Image source blocked by outbound policy', retryable: false } });
    });
    const parsed = responseSchema.safeParse(response);
    if (!parsed.success) throw new MediaBoundaryFailure({ error: { code: 'unavailable', message: 'Invalid guarded HTTP response', retryable: false } });
    const reply = parsed.data;
    if (reply.finalUrl && !importSchema.shape.sourceUrl.safeParse(reply.finalUrl).success) {
      throw new MediaBoundaryFailure({ error: { code: 'forbidden', message: 'Image source blocked by outbound policy', retryable: false } });
    }
    if (reply.status === 404) throw new MediaBoundaryFailure({ error: { code: 'invalid_input', message: 'Image source returned HTTP 404. Request a fresh URL.', retryable: false } });
    if (reply.status < 200 || reply.status >= 300) throw new MediaBoundaryFailure({ error: { code: 'invalid_input', message: `Image source request refused with HTTP ${reply.status}`, retryable: false } });
    const clipped = reply.bodyBytesTruncated ?? reply.bodyTruncated === true;
    if (clipped || (reply.bodyBytes?.byteLength ?? 0) > required.maxBytes) {
      throw new MediaBoundaryFailure({ error: { code: 'limit_exceeded', message: 'Image exceeds the import size limit', retryable: false } });
    }
    return reply;
  } };
}
