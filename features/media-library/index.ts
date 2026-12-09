export { createMediaLibrary } from "./src/service.js";
/** Bounded tool inputs retain the service's import operation-ID equality check. */
export { importSchema as assetImportRequestSchema, cropRequestSchema as placementCropRequestSchema, linkSchema as provenanceLinkSchema } from "./src/validation.js";
export type { AssetDetails, AssetImportRequest, Asset, AssetProvenance, AssetCost, PlacementCropRequest, PlacementCrop, AssetQuery, AssetPage, BlobReference, ImportedAsset, ProvenanceLink, PlacementCropPreset, MediaLibrary } from "./src/types.js";
export type { MediaRepoPort, JiniMediaPort, JiniMediaDependencies, BlobStorePort, GuardedAssetImportPort, ImageTransformPort, MediaAuditPort } from "./src/ports.js";
export { createMemoryMediaRepo, createMemoryJiniMedia, createMemoryBlobStore, createMemoryGuardedAssetImport, createMemoryImageTransform, createMemoryMediaAudit } from "./src/memory.js";
export type { Outcome, CallContext, CallOptions, ClockPort, IdPort, Scope, ConfirmationCard, HaltStopRequest, HaltStopPermit, GenerationAllowanceSettings, GenerationCostQuote, GenerationApprovalRequirement, MeasurementGrant } from "@open-marketing/contracts";
export { PLACEMENT_CROP_PRESETS } from './src/presets.js';
export type { MediaRecord, AssetBlobRecord, AssetRenditionRecord, TransformParams } from '@jini-ai/cms/media';
export { createJiniMediaAdapter } from './src/jini-media.js';
export { createJiniBlobStore } from './src/blob-adapter.js';
export { createJiniImageTransform } from './src/transform-adapter.js';
export { createSqlMediaRepo } from './src/sql.js';
export type { MediaSqlPort } from './src/sql.js';
export { createMemoryJiniDependencies, createMemoryMediaObserver } from './src/memory.js';
export { createJiniGuardedAssetImport } from './src/import-adapter.js';
export type { JiniAssetImportDependencies } from './src/import-adapter.js';
export { createImageInspectionAdapter, createMemoryImageInspection, DEFAULT_IMAGE_LIMITS } from './src/image-inspection.js';
export type { ImageInspectionPort } from './src/ports.js';
export type { ImageInspection, ImageInspectionLimits } from './src/types.js';

/** Shared canonical CMS record boundary for host persistence and media adapters. */
export { recordSchema as canonicalMediaRecordSchema } from './src/validation.js';
export { createJiniLibraryFiles, type LibraryFileEffects } from './src/library-files.js';

export { createMediaSharing, mediaShareReviewSchema } from './src/media-sharing.js';
export type { MediaShareProvider, MediaShareConnections, MediaShareJobs } from './src/media-sharing.js';
export { createMediaShareStore } from './src/media-share-store.js';
export { mediaFolderNameSchema } from './src/validation.js';
