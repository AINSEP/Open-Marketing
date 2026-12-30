import type { UploadMediaDeps, ResolveMediaRenditionDeps, UpdateMediaMetadataRequired, PutBlobInput, BlobStorePort as JiniBlobStorePort } from '@jini-ai/cms/media';
import type { Outcome, CallContext, CallOptions } from '@open-marketing/contracts';
import type { MediaLibrary, Asset, AssetDetails, AssetCost, AssetImportRequest, AssetQuery, AssetPage, ImportedAsset, PlacementCropRequest, PlacementCrop, ProvenanceLink, ImageInspection } from './types.js';

/** Public upstream dependencies for the feature adapter; no Jini internals or driver types. */
export type JiniMediaDependencies = UploadMediaDeps & ResolveMediaRenditionDeps & {
    mediaRepo: UpdateMediaMetadataRequired["deps"]["mediaRepo"] & {
        /** Match the trashed record and remove it with its rendition rows in one write. */
        removeTrashed(required: { workspaceId: string; id: string; ifVersion: number }): Promise<{ applied: boolean }>;
        /** The rows that share one stored file, for Jini's reference check. Without it the whole Library is listed,
         * which a bounded store refuses past its limit. NEEDS: Jini should ask by hash. */
        listBySource?(required: { workspaceId: string; sha256: string }): ReturnType<UpdateMediaMetadataRequired["deps"]["mediaRepo"]["list"]>;
    };
};
/** OM-owned append-only marketing metadata only. Canonical assets/blobs are owned by Jini. */
export interface MediaRepoPort {
    saveCrop(required: { context: CallContext; crop: PlacementCrop }, optional?: CallOptions): Promise<Outcome<PlacementCrop>>;
    appendProvenance(required: { context: CallContext; link: ProvenanceLink }, optional?: CallOptions): Promise<Outcome<void>>;
    appendCost(required: { context: CallContext; cost: AssetCost }, optional?: CallOptions): Promise<Outcome<void>>;
    evidence(required: { context: CallContext; operationId: string }, optional?: CallOptions): Promise<Outcome<{ provenance: readonly ProvenanceLink[]; costs: readonly AssetCost[] }>>;
}
/** OM Outcome/scope adapter over public Jini media services and repositories. No duplicate asset store. */
export interface JiniMediaPort {
    read(required: Parameters<MediaLibrary['readImage']>[0] & { includeDocuments?: boolean }, optional?: CallOptions): ReturnType<MediaLibrary['readImage']>;
    save(required: { context: CallContext; asset: Asset }, optional?: CallOptions): Promise<Outcome<Asset>>;
    get(required: { context: CallContext; assetId: string }, optional?: CallOptions): Promise<Outcome<Asset>>;
    findByDigest(required: { context: CallContext; contentDigest: string }, optional?: CallOptions): Promise<Outcome<Asset | null>>;
    list(required: { context: CallContext; query: AssetQuery }, optional?: CallOptions): Promise<Outcome<AssetPage>>;
    updateDetails(required: { context: CallContext; assetId: string; details: AssetDetails }, optional?: CallOptions): Promise<Outcome<Asset>>;
    trash(required: { context: CallContext; assetId: string }, optional?: CallOptions): Promise<Outcome<Asset>>;
    restore(required: { context: CallContext; assetId: string }, optional?: CallOptions): Promise<Outcome<Asset>>;
    purge(required: { context: CallContext; assetId: string; ifVersion?: number }, optional?: CallOptions): Promise<Outcome<void>>;
}
/** Scope/error wrapper around Jini's content-addressed blob store; adapters reuse its putIfAbsent. */
export interface BlobStorePort {
    put(required: { context: CallContext; input: PutBlobInput }, optional?: CallOptions): Promise<Outcome<Awaited<ReturnType<JiniBlobStorePort['putIfAbsent']>>>>;
    read(required: { context: CallContext; storageKey: string }, optional?: CallOptions): Promise<Outcome<Uint8Array>>;
    remove(required: { context: CallContext; storageKey: string }, optional?: CallOptions): Promise<Outcome<void>>;
}
/** Guarded Jini URL import adapter: host guard owns DNS/peer/redirect policy; OM validates bytes and decoded dimensions. */
export interface GuardedAssetImportPort {
    upload(required: Parameters<MediaLibrary['uploadImage']>[0] & { kind?: 'media' | 'document' }, optional?: CallOptions): ReturnType<MediaLibrary['uploadImage']>;
    import(required: { context: CallContext; request: AssetImportRequest }, optional?: CallOptions): Promise<Outcome<ImportedAsset>>;
}
/** Adapter to Jini registerTransform/resolveMediaRendition, using injected placement presets. */
export interface ImageTransformPort {
    crop(required: { context: CallContext; request: PlacementCropRequest }, optional?: CallOptions): Promise<Outcome<PlacementCrop>>;
}
/** Inject a bounded full decode/inspection. Jini 0.5.6's transformer does not expose this metadata.
 * The host must honor maxPixels before allocating decoded buffers and bound execution time.
 * @example inspection.inspect({ context, bytes, contentType: 'image/png', maxPixels: 40000000 })
 */
export interface ImageInspectionPort {
    inspect(required: { context: CallContext; bytes: Uint8Array; contentType: string; maxPixels: number }, optional?: CallOptions): Promise<Outcome<ImageInspection>>;
}
/** Idempotent marketing audit append; never grants generation or tool authority. */
export interface MediaAuditPort {
    record(required: { context: CallContext; operationId: string; assetId: string }, optional?: CallOptions): Promise<Outcome<void>>;
}
