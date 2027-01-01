import type { Reporter } from '../observability/evidence.js';
import { z } from 'zod';
import { bindMediaBlobGc } from './media-blob-gc.js';
import type { MediaUseSource } from './media-use.js';
import { catalogMediaRepos, insertPackageRow, packageRow, readMediaRows, rollbackChatRows, type MediaSql } from './media-record-store.js';
import { createDocumentArchiveReader } from '@jini-ai/cms/media/site/document-archive';
import { createYauzlAgentPluginArchiveReader, type YauzlPort } from '@jini-ai/agent-plugins/lifecycle/yauzl';
import type { Sharp } from 'sharp';
/** Feature instances for the one catalog. All persistence shares the boot-owned kernel. */
import type { CallContext, CallOptions, ClockPort, IdPort, ObserverPort, Outcome, Scope, UnitOfWork } from '@open-marketing/contracts';
import { createAuditService, createSqlAuditRepo, createMemoryAuditRedactor } from '@open-marketing/audit';
import type { AuditService } from '@open-marketing/audit';
import { createSqlWorkspaceRepo, createSqlWorkspaceListing, rememberWorkspaceConnection } from '@open-marketing/workspaces';
import { createSqlScopedJobs } from '@open-marketing/jobs';
import { createSqlBrandRepo } from '@open-marketing/brand';
import { createSqlPaidSendingAllowances } from '@open-marketing/safety';
import type { SafetySqlDatabase } from '@open-marketing/safety';
import { createMeasureService } from '@open-marketing/measure';
import type { MeasureRepoPort, TrackedLinkPort, PlatformReportingPort } from '@open-marketing/measure';
import { digestArguments } from '@open-marketing/safety';
import type { bindServerDatabase } from './database.js';
import { localFailure } from './local-auth.js';
import { bindMeasurementGrants } from './conversions.js';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { addonPackageMaxBytes, addonFolderJsonMaxBytes, addonUploadSchema } from '@open-marketing/contracts';
import { mimeForTransformFormat, MediaValidationError, withSha256Lock, type DocumentTextExtractorPort } from '@jini-ai/cms/media';
import { createCatalogMediaFiles } from './catalog-media-files.js';
import { unreadablePdf } from './pdf-admission.js';
import { createUnpdfDocumentTextExtractor } from '@jini-ai/cms/media/plugins/document-text/unpdf';
import { createHttpClient, createNodeGuardedHttpPorts } from '@jini-ai/platform/http/guarded';
import { createMediaLibrary, createSqlMediaRepo, createJiniMediaAdapter,
    createJiniGuardedAssetImport, createJiniImageTransform, createImageInspectionAdapter, createJiniLibraryFiles } from '@open-marketing/media-library';
import type { Asset, JiniMediaDependencies, JiniAssetImportDependencies, MediaLibrary } from '@open-marketing/media-library';
import type { CampaignSqlPort } from '@open-marketing/campaigns';

export type StageBrowserUpload = (required: { context: CallContext; mediaId: string; uploadRoot: string },
    optional?: CallOptions) => ReturnType<ReturnType<typeof createCatalogMediaFiles>['stageBrowserUpload']>;

type MediaEffects = ReturnType<typeof createCatalogMediaFiles> & { pdfText: DocumentTextExtractorPort } & Pick<JiniMediaDependencies, 'blobStore' | 'imageTransformer' | 'createHash' | 'documentArchiveReader'>
    & Pick<JiniAssetImportDependencies, 'httpClient' | 'outboundGuard' | 'localClient'>
    & Pick<Parameters<typeof createImageInspectionAdapter>[0], 'decode'>;

/** Durable append-only audit with the existing conservative local reference redactor.
 * @complexity O(1) construction; SQL methods inherit bounded owning queries. */
export function bindCatalogAudit(required: { unit: UnitOfWork; clock: ClockPort; ids: IdPort; observer: ObserverPort }): AuditService {
    return createAuditService({ repo: createSqlAuditRepo({ ...required, db: required.unit }), redactor: createMemoryAuditRedactor({}) }, { observer: required.observer });
}
/** Lifecycle adapters record through the owning audit service; no second evidence store. */
export function catalogAuditPort(required: { audit: AuditService }) {
    return { async record(input: { context: CallContext; operationId: string; outcome: string }): Promise<Outcome<void>> {
        const digest = digestArguments({ arguments: { outcome: input.outcome } });
        if (!digest.ok) return digest;
        const recorded = await required.audit.record({ context: input.context, entry: { operationId: input.operationId,
            kind: 'outcome', argumentsDigest: digest.value, references: [] } });
        return recorded.ok ? { ok: true, value: undefined } : recorded;
    } };
}
/** Lookup never authenticates or binds accounts; authenticated ingress supplies its scope. */
export function bindCatalogScope(required: { database: ReturnType<typeof bindServerDatabase>; safetyDb: SafetySqlDatabase; clock: ClockPort; ids: IdPort; observer: ObserverPort; timezone: string }) {
    const repo = createSqlWorkspaceRepo({ db: required.database.workspace }, { observer: required.observer });
    return { accountBindings: { ...repo, rememberConnection: (input: { scope: Scope; connectionId: string }) => rememberWorkspaceConnection({ db: required.database.workspace, ...input }) }, workspaces: createSqlWorkspaceListing({ db: required.database.workspace, observer: required.observer }),
        brand: { repo: createSqlBrandRepo({ db: required.database.workspace }), clock: required.clock },
        jobs: createSqlScopedJobs({ database: required.database.unit, clock: required.clock, observer: required.observer }),
        paidSending: createSqlPaidSendingAllowances({ db: required.safetyDb, clock: required.clock, observer: required.observer, timezone: required.timezone }),
        measurementGrants: bindMeasurementGrants({ database: required.database.workspace, clock: required.clock, ids: required.ids, observer: required.observer }) };
}
/** Explicit zero-spend sandbox report, never a fabricated live vendor observation. Account ID
 * must be sandbox-account. Real platform reports remain I-2. @complexity O(1), no egress. */
export function sandboxPlatformReports(required: { clock: ClockPort; ids: IdPort }): PlatformReportingPort {
    return { async snapshot({ query }) {
        if (query.accountId !== 'sandbox-account') return localFailure({ code: 'unavailable', message: 'I-2: connect a platform report backend; local reports use sandbox-account' });
        return { ok: true, value: { snapshotId: required.ids.next({}), accountId: query.accountId, window: query.window,
            spend: { currency: query.currency, minorUnits: 0 }, timezone: query.timezone, attributionWindow: query.attributionWindow, retrievedAt: required.clock.now({}) } };
    } };
}
/** Interactive measure reads/link creation reuse real storage. Verified ingestion and delivery
 * are never catalog tools. */
export function bindCatalogMeasure(required: { repo: MeasureRepoPort; links: TrackedLinkPort; reports: PlatformReportingPort; clock: ClockPort; observer: ObserverPort }) {
    return createMeasureService({ ...required,
        policy: { async assess() { return { ok: true, value: { allowed: false } }; } },
    }, { observer: required.observer });
}

async function activeRecords({ scope, context, repo }: { scope: CallContext['scope']; context: CallContext; repo: JiniMediaDependencies['mediaRepo'] }) {
    if (!sameMediaScope({ expected: scope, context })) throw new MediaValidationError({ message: 'Media scope mismatch' });
    const records = await repo.list({ workspaceId: scope.workspaceId });
    return records.filter(record => record.status === 'active');
}

/** Bind the public media service to scoped SQL/Jini records and explicit host effects.
 * No I/O occurs at construction. Failures stay with the media boundary and its observer.
 * @example bindCatalogMedia({ db, context, clock, ids, observer, audit, effects });
 * @complexity O(1) construction; canonical lists read bounded SQL batches.
 */
export function bindCatalogMedia(required: { db: CampaignSqlPort; context: CallContext; clock: ClockPort; ids: IdPort;
    observer: ObserverPort; audit: AuditService; effects: MediaEffects; uses?: readonly MediaUseSource[] }): MediaLibrary & ChatMedia & ReturnType<typeof createJiniLibraryFiles> & {
    collectMediaBlobs(options?: { reporter?: Reporter }): Promise<void>;
    stageBrowserUpload: StageBrowserUpload;
    listPublishedDocuments(input: { context: CallContext }): Promise<readonly Asset['record'][]>;
    listPublishedImages(input: { context: CallContext }): Promise<readonly Asset['record'][]> } {
    const scope = required.context.scope;
    const dependencies: JiniMediaDependencies = { ...required.effects, ...catalogMediaRepos({ ...required, publishedOnly: true }),
        clock: { nowMs: () => required.clock.now({}) }, idGen: { newId: () => required.ids.next({}) } };
    const observed = { observer: required.observer };
    const inspection = createImageInspectionAdapter({ scope, decode: required.effects.decode }, observed);
    const adapter = createJiniMediaAdapter({ scope, dependencies }, observed);
    const attachmentAdapter = createJiniMediaAdapter({ scope, dependencies: { ...dependencies, ...catalogMediaRepos(required) } }, observed);
    const library = createMediaLibrary({
        repo: createSqlMediaRepo({ db: required.db, scope }, observed),
        media: adapter,
        importer: createJiniGuardedAssetImport({ ...required.effects, scope, dependencies, inspection }, { ...observed, maxBytes: 10000000, timeoutMs: 20000 }),
        transforms: createJiniImageTransform({ scope, dependencies }, { ...observed, inspection }),
        audit: { record: input => catalogAuditPort(required).record({ ...input, outcome: 'media:' + input.assetId }) },
    }, observed);
    return { ...library, collectMediaBlobs: bindMediaBlobGc({ ...required, ...dependencies, uses: required.uses ?? [] }), ...createJiniLibraryFiles({ scope, dependencies, effects: required.effects.files, inspection }, observed), ...packageAttachments({ ...required, blobStore: dependencies.blobStore }),
        async stageBrowserUpload({ context, mediaId, uploadRoot }, options) {
            const asset = await adapter.get({ context, assetId: mediaId }, options);
            if (!asset.ok) return asset;
            const { record, blob } = asset.value;
            if (record.status !== 'active' || record.kind === 'document' || blob.status !== 'active') {
                return localFailure({ code: 'forbidden', message: 'Choose an image or video from Media.' });
            }
            return required.effects.stageBrowserUpload({ ...blob, filename: record.originalFilename ?? 'upload', uploadRoot }, options);
        },
        readAttachment: (input, options) => attachmentAdapter.read({ ...input, includeDocuments: true }, options),
        readPublishedAttachment: (input, options) => adapter.read({ ...input, includeDocuments: true }, options),
        async listPublishedDocuments({ context }: { context: CallContext }) {
            return (await activeRecords({ scope, context, repo: dependencies.mediaRepo })).filter(record => record.kind === 'document');
        },
        async listPublishedImages({ context }: { context: CallContext }) {
            return (await activeRecords({ scope, context, repo: dependencies.mediaRepo })).filter(record => record.source.contentType?.startsWith('image/'));
        },
        async uploadAttachment(input, options) {
            if (!sameMediaScope({ expected: scope, context: input.context })) return localFailure({ code: 'forbidden', message: 'Media scope mismatch' });
            const unreadable = input.kind === 'document' ? await unreadablePdf({ ...input, extractor: required.effects.pdfText }, options) : undefined;
            if (unreadable) {
                const batchId = input.batchId;
                if (batchId) await withSha256Lock({ key: chatAttachmentLockKey({ scope }), criticalSection: () => rollbackChatRows({ ...required, batchId }) });
                return { ok: false, error: unreadable };
            }
            const attachmentDeps = { ...dependencies, ...catalogMediaRepos({ ...required, batchId: input.batchId }) };
            const importer = createJiniGuardedAssetImport({ ...required.effects, scope, dependencies: attachmentDeps, inspection }, observed);
            return withSha256Lock({ key: chatAttachmentLockKey({ scope }), criticalSection: async () => {
                const result = await importer.upload(input, options);
                if (input.batchId && (!result.ok || options?.signal?.aborted)) await rollbackChatRows({ ...required, batchId: input.batchId });
                return options?.signal?.aborted ? localFailure({ code: 'cancelled', message: 'Attachment upload cancelled' }) : result;
            } });
        },
        async rollbackAttachments(input) {
            if (!sameMediaScope({ expected: scope, context: input.context })) return localFailure({ code: 'forbidden', message: 'Media scope mismatch' });
            await withSha256Lock({ key: chatAttachmentLockKey({ scope }), criticalSection: () => rollbackChatRows({ ...required, batchId: input.batchId }) });
            return { ok: true, value: undefined };
        },
    };
}

export interface ChatMedia extends ReturnType<typeof packageAttachments> {
    readAttachment: MediaLibrary['readImage'];
    readPublishedAttachment: MediaLibrary['readImage'];
    uploadAttachment(required: Parameters<MediaLibrary['uploadImage']>[0] & { kind: 'media' | 'document'; batchId?: string }, optional?: CallOptions): ReturnType<MediaLibrary['uploadImage']>;
    rollbackAttachments(required: { context: CallContext; batchId: string }): Promise<Outcome<void>>;
}
function sameMediaScope(required: { expected: Scope; context: CallContext }): boolean {
    return required.context.scope.ownerId === required.expected.ownerId && required.context.scope.workspaceId === required.expected.workspaceId;
}
/** One scope lock covers whole-turn acceptance and all provisional writes/rollback in that library. */
export function chatAttachmentLockKey(required: { scope: Scope }): string {
    return 'om-chat:' + JSON.stringify([required.scope.ownerId, required.scope.workspaceId]);
}

/** Opaque packages share the scoped attachment rows, blob store and provisional batch lock. */
function packageAttachments(deps: MediaSql & { ids: IdPort; blobStore: JiniMediaDependencies['blobStore'] }) {
    return {
        async uploadPackage(input: { context: CallContext; name: string; kind: 'zip' | 'files'; bytes: Uint8Array; batchId?: string; signal?: AbortSignal }) {
            const scope = deps.context.scope;
            if (!sameMediaScope({ expected: scope, context: input.context })) return localFailure<never>({ code: 'forbidden', message: 'Attachment scope mismatch' });
            return withSha256Lock({ key: chatAttachmentLockKey({ scope }), criticalSection: async () => {
                const result = await storePackage({ ...deps, input });
                if (input.batchId && (!result.ok || input.signal?.aborted)) await rollbackChatRows({ ...deps, batchId: input.batchId });
                return input.signal?.aborted ? localFailure<never>({ code: 'cancelled', message: 'Attachment upload cancelled' }) : result;
            } });
        },
        async packageAttachment(input: { context: CallContext; id: string }) {
            const scope = deps.context.scope;
            if (!sameMediaScope({ expected: scope, context: input.context })) return;
            const [row] = await readMediaRows({ ...deps, kind: 'media', workspaceId: scope.workspaceId, schema: packageRow,
                where: "AND record_key=$4 AND json_extract(payload,'$.packageKind') IS NOT NULL", values: [input.id] });
            if (!row) return;
            return { ...row, bytes: () => deps.blobStore.get({ storageKey: row.storageKey }) };
        },
    };
}

async function storePackage(required: MediaSql & { ids: IdPort; blobStore: JiniMediaDependencies['blobStore'];
    input: { name: string; kind: 'zip' | 'files'; bytes: Uint8Array; batchId?: string; signal?: AbortSignal } }) {
    const { input } = required;
    if (!validPackageBytes(input) || input.signal?.aborted) return localFailure<never>({ code: 'invalid_input', message: 'Invalid package attachment' });
    try {
        const { workspaceId } = required.context.scope;
        const id = required.ids.next({});
        const sha256 = createHash('sha256').update(input.bytes).digest('hex');
        return await withSha256Lock({ key: sha256, criticalSection: async () => {
            const { storageKey } = await required.blobStore.put({ workspaceId, sha256, bytes: input.bytes });
            const record = packageRow.parse({ workspaceId, name: input.name, size: input.bytes.byteLength,
                packageKind: input.kind, storageKey, chatBatch: input.batchId });
            await insertPackageRow({ ...required, id, record });
            return { ok: true as const, value: { path: id, name: record.name, size: record.size } };
        } });
    } catch (error) {
        const cause = error instanceof Error ? error.message : String(error);
        return localFailure<never>({ message: `Package attachment unavailable: ${cause}`.slice(0, 1024) });
    }
}

function validPackageBytes(input: { kind: 'zip' | 'files'; bytes: Uint8Array }): boolean {
    if (input.kind === 'zip') {
        const signature = Buffer.from(input.bytes.subarray(0, 4)).toString('hex');
        return input.bytes.byteLength <= addonPackageMaxBytes && (signature === '504b0304' || signature === '504b0506');
    }
    if (input.bytes.byteLength > addonFolderJsonMaxBytes) return false;
    try { return addonUploadSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input.bytes))).data?.kind === 'files'; }
    catch { /* Malformed uploads cannot establish a folder package. */ return false; }
}

/** Native adapters are constructed only by boot. Codec loading is lazy and absence fails closed.
 * HTTPS ingress pins every resolved peer and redirect; encoded/decoded HTTP bytes cap at 10 MB.
 * @example createCatalogMediaEffects({ stateRoot, clock });
 * @complexity O(1) construction, no file/network/codec I/O until invocation.
 */
export type CatalogMediaHttpPorts = Pick<ReturnType<typeof createNodeGuardedHttpPorts>, 'dns' | 'transport'>;

export function createCatalogMediaEffects(required: { stateRoot: string; clock: ClockPort }, optional?: { httpPorts?: CatalogMediaHttpPorts }): MediaEffects {
    const ports = createNodeGuardedHttpPorts({});
    const httpClient = createHttpClient({ ...ports, ...optional?.httpPorts, clock: { ...ports.clock, nowMs: () => required.clock.now({}) }, userAgent: 'Open-Marketing',
        policy: { allowedSchemes: ['https'], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 3,
            connectTimeoutMs: 10000, maxResponseBytes: 10000000, maxDecompressedBytes: 10000000 } });
    const yauzl = createRequire(import.meta.url)('yauzl') as YauzlPort;
    const documentArchiveReader = createDocumentArchiveReader({ yauzl, createArchiveReader: createYauzlAgentPluginArchiveReader });
    return { createHash, documentArchiveReader, pdfText: createUnpdfDocumentTextExtractor({}), ...createCatalogMediaFiles({ root: join(required.stateRoot, 'media') }), httpClient,
        outboundGuard: { send: ({ request, httpClient }) => httpClient.send({ request }) },
        localClient: ({ url, host }) => createHttpClient({ ...ports, ...optional?.httpPorts,
            clock: { ...ports.clock, nowMs: () => required.clock.now({}) }, userAgent: 'Open-Marketing',
            policy: { allowedSchemes: ['http', 'https'], denyPrivateAddresses: true,
                devHostAllowlist: host === 'localhost' ? [] : [host], loopbackOriginAllowlist: [url.origin], maxRedirects: 0,
                connectTimeoutMs: 10000, maxResponseBytes: 10000000, maxDecompressedBytes: 10000000 } }),
        decode: inspectCatalogImage,
        imageTransformer: { async transform({ bytes, params }) {
            const pipeline = catalogImagePipeline({ bytes, maxPixels: 40000000 });
            try {
                const output = await pipeline.resize({ width: params.width, height: params.height, fit: params.fit })
                    .toFormat(params.format, { quality: params.quality }).toBuffer();
                return { bytes: output, contentType: mimeForTransformFormat({ format: params.format }) };
            } finally { pipeline.destroy(); }
        } } };
}

type CatalogImagePipeline = Sharp;
/** Jini's Sharp adapter has no pixel/deadline options; configure its optional codec peer here. */
export function catalogImagePipeline(required: { bytes: Uint8Array; maxPixels: number }): CatalogImagePipeline {
    const require = createRequire(import.meta.url);
    const sharp = createRequire(require.resolve('@jini-ai/cms/media/node'))('sharp') as typeof import('sharp').default;
    return sharp(required.bytes, { limitInputPixels: required.maxPixels, failOn: 'warning' }).timeout({ seconds: 10 });
}
/** Full bounded decode before any import write. Metadata alone is not evidence of valid pixels.
 * Abort destroys the pipeline; the native codec timeout also bounds work after cancellation.
 * @complexity O(decoded pixels), <=40 million pixels, one frame, ten seconds.
 */
async function inspectCatalogImage(required: Parameters<MediaEffects['decode']>[0], optional?: Parameters<MediaEffects['decode']>[1]): Promise<unknown> {
    const pipeline = catalogImagePipeline(required);
    const abort = () => pipeline.destroy();
    optional?.signal?.addEventListener('abort', abort, { once: true });
    try {
        optional?.signal?.throwIfAborted();
        const metadata = z.object({ width: z.number().int().positive().max(8000), height: z.number().int().positive().max(8000),
            pages: z.number().int().min(1).max(1).optional() }).parse(await pipeline.metadata());
        if (metadata.width * metadata.height > required.maxPixels) throw new MediaValidationError({ message: 'Image pixel limit exceeded' });
        await pipeline.stats();
        return { width: metadata.width, height: metadata.height, frames: metadata.pages ?? 1 };
    } finally { optional?.signal?.removeEventListener('abort', abort); pipeline.destroy(); }
}
