import type { MediaRecord, AssetBlobRecord, AssetRenditionRecord, TransformParams } from '@jini-ai/cms/media';
import type { Outcome, CallContext, CallOptions, Money, Page, PageQuery } from '@open-marketing/contracts';

/** Jini owns the canonical record and bytes; OM attaches append-only marketing evidence. */
export type Asset = { readonly record: MediaRecord; readonly blob: AssetBlobRecord; readonly provenance: AssetProvenance | null };
/** Evidence is required for imports, including uploads without a generation prompt. */
export type AssetProvenance = {
    readonly operationId: string;
    readonly source: string;
    readonly prompt: string | null;
    readonly model: string | null;
    readonly seed: number | null;
    readonly cost: Money | null;
    readonly vendorTerms: { readonly url: string; readonly digest: string; readonly observedAt: number } | null;
    readonly rights: { readonly evidenceId: string; readonly license: string; readonly permittedUses: readonly string[] };
    readonly generationId?: string;
    readonly quoteId?: string;
    readonly providerJobId?: string;
    readonly reservationId?: string;
};
/** URL ingestion uses public Jini import services behind the injected outbound guard. */
export type AssetImportRequest = { readonly sourceUrl: string; readonly allowLocal?: boolean; readonly operationId: string; readonly expectedDigest?: string; readonly provenance: AssetProvenance };
/** Estimated, observed and linked corrective costs survive absent or delayed output. */
export type AssetCost = { readonly observationId: string; readonly operationId: string; readonly amount: Money; readonly kind: 'estimated' | 'actual' | 'correction'; readonly correctionOf?: string };
/** Named, versioned Jini transforms supply non-destructive placement crops. */
export type PlacementCropPreset = { readonly placement: string; readonly version: number; readonly params: Readonly<TransformParams> };
/** Caller selects a registered preset rather than sending arbitrary transform parameters. */
export type PlacementCropRequest = { readonly assetId: string; readonly placement: string; readonly presetVersion: number };
/** Jini owns rendition bytes/metadata; OM owns the placement link. */
export type PlacementCrop = PlacementCropRequest & { readonly cropId: string; readonly rendition: AssetRenditionRecord };
/** Bounded OM pagination over Jini workspace-scoped assets. */
export type AssetQuery = PageQuery & { readonly status?: 'active' | 'trashed'; readonly query?: string; readonly folder?: string };
/** Owner-editable descriptive fields; absent fields keep their stored value. */
export type AssetDetails = { readonly title?: string; readonly alt?: string; readonly caption?: string; readonly credit?: string };
export type AssetPage = Page<Asset>;
/** Content-addressed Jini storage identity, never an independently invented OM blob ID. */
export type BlobReference = Pick<AssetBlobRecord, 'workspaceId' | 'sha256' | 'storageKey'>;
/** Guarded URL ingestion returns the canonical Jini asset, not a parallel asset record. */
export type ImportedAsset = Asset;
/** Decoded per-frame dimensions; frames includes every page/animation frame inspected by the codec. */
export type ImageInspection = { readonly width: number; readonly height: number; readonly frames: number };
/** Host codecs enforce maxPixels before allocation; OM also checks decoded edge/frame totals. */
export type ImageInspectionLimits = { readonly maxEdge: number; readonly maxPixels: number; readonly maxFrames: number };
/** Append-only evidence may exist before an asset, or after failed generation. */
export type ProvenanceLink = { readonly provenance: AssetProvenance; readonly assetId?: string };
/** Thin OM orchestration: evidence/cost/placement policy over public Jini media operations. */
export interface MediaLibrary {
    /** Admit bounded still-image bytes into canonical storage; e.g. uploadImage({ context, bytes, filename, contentTypes }). */
    uploadImage(required: { context: CallContext; bytes: Uint8Array; filename: string; contentTypes: readonly string[] }, optional?: CallOptions): Promise<Outcome<Asset>>;
    /** Read a scoped image, active unless includeTrashed; maxBytes bounds returned bytes after the existing bounded blob read. */
    readImage(required: { context: CallContext; assetId: string; maxBytes: number; includeTrashed?: boolean }, optional?: CallOptions): Promise<Outcome<{ asset: Asset; bytes: Uint8Array }>>;
    importAsset(required: { context: CallContext; request: AssetImportRequest }, optional?: CallOptions): Promise<Outcome<Asset>>;
    createCrop(required: { context: CallContext; request: PlacementCropRequest }, optional?: CallOptions): Promise<Outcome<PlacementCrop>>;
    get(required: { context: CallContext; assetId: string }, optional?: CallOptions): Promise<Outcome<Asset>>;
    list(required: { context: CallContext; query: AssetQuery }, optional?: CallOptions): Promise<Outcome<AssetPage>>;
    updateDetails(required: { context: CallContext; assetId: string; details: AssetDetails }, optional?: CallOptions): Promise<Outcome<Asset>>;
    /** Trash and restore keep the bytes; purge deletes a trashed asset for good. */
    trash(required: { context: CallContext; assetId: string }, optional?: CallOptions): Promise<Outcome<Asset>>;
    restore(required: { context: CallContext; assetId: string }, optional?: CallOptions): Promise<Outcome<Asset>>;
    purge(required: { context: CallContext; assetId: string; ifVersion?: number }, optional?: CallOptions): Promise<Outcome<void>>;
    recordProvenance(required: { context: CallContext; link: ProvenanceLink }, optional?: CallOptions): Promise<Outcome<void>>;
    recordCost(required: { context: CallContext; cost: AssetCost }, optional?: CallOptions): Promise<Outcome<void>>;
}
