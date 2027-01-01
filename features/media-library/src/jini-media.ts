import { MediaConflictError, getMediaById, listMedia, parseMediaHtmlAttributes, purgeMedia, sniffContentType, trashMedia, updateMediaMetadata } from '@jini-ai/cms/media';
import type { MediaRecord } from '@jini-ai/cms/media';
import { z } from 'zod';
import { chatDocumentMaxBytes, chatImageMaxBytes, digestSchema, idSchema, parseBoundary } from '@open-marketing/contracts';
import type { CallContext, CallOptions, Outcome, Scope, ObserverPort } from '@open-marketing/contracts';
import type { Asset, AssetPage, AssetQuery } from './types.js';
import type { JiniMediaDependencies, JiniMediaPort } from './ports.js';
import { createJiniBlobStore } from './blob-adapter.js';
import { IMAGE_CONTENT_TYPES } from './image-inspection.js';
import { boundary } from './boundary.js';
import { assetSchema, blobSchema, checkContext, detailsSchema, fail, querySchema, recordSchema, success } from './validation.js';

function canReadAsset({ record, includeDocuments, includeTrashed }: {
  record: MediaRecord; includeDocuments?: boolean; includeTrashed?: boolean;
}): boolean {
  if (record.kind === 'document') return includeDocuments === true && record.status === 'active';
  return record.status === 'active' || includeTrashed === true;
}

/** Scoped Outcome wrapper over public Jini repositories/services; marketing evidence remains in MediaRepoPort.
 * save registers an already-ingested canonical asset and refuses replacement. It never uploads arbitrary bytes.
 * @complexity Keyset pages stop after one extra match. Unpaged repositories retain the bounded fallback.
 * @example createJiniMediaAdapter({ scope, dependencies })
 */
export function createJiniMediaAdapter(required: { scope: Scope; dependencies: JiniMediaDependencies }, optional?: { observer?: ObserverPort }): JiniMediaPort {
  const { dependencies: deps } = required;
  /** Shared scope and ID checks for the owner's one-asset writes. */
  const write = <T>(input: { input: { context: CallContext; assetId: string }; options?: CallOptions; operation: string; run: (id: { workspaceId: string; id: string }) => Promise<Outcome<T>> }): Promise<Outcome<T>> => {
    const context = checkContext({ context: input.input.context, options: input.options, scope: required.scope });
    if (!context.ok) return Promise.resolve(context);
    if (!idSchema.safeParse(input.input.assetId).success) return Promise.resolve(fail({ code: 'invalid_input', message: 'Invalid asset ID' }));
    return boundary({ context: input.input.context, operation: input.operation, run: () => input.run({ workspaceId: required.scope.workspaceId, id: input.input.assetId }) }, optional);
  };
  return {
    /** Refuse missing/trashed records before reading bytes; verify stored digest and the requested byte bound on read.
     * @complexity O(bytes), bounded by the configured media and caller limits.
     */
    async read(input, options) {
      const parsed = parseBoundary({ schema: z.object({ assetId: idSchema, maxBytes: z.number().int().positive().max(chatDocumentMaxBytes) }), input });
      if (!parsed.ok) return parsed;
      const media = createJiniMediaAdapter(required, optional);
      const asset = await media.get({ context: input.context, assetId: parsed.value.assetId }, options);
      if (!asset.ok) return asset;
      const record = asset.value.record;
      const document = record.kind === 'document';
      if (!canReadAsset({ ...input, record })) return fail({ code: 'forbidden', message: 'Asset is absent or inaccessible' });
      const kindLimit = document ? chatDocumentMaxBytes : chatImageMaxBytes;
      const blobs = createJiniBlobStore({ scope: required.scope, store: deps.blobStore, maxBytes: kindLimit }, optional);
      const bytes = await blobs.read({ context: input.context, storageKey: asset.value.blob.storageKey }, options);
      if (!bytes.ok) return bytes;
      if (bytes.value.byteLength > parsed.value.maxBytes) return fail({ code: 'limit_exceeded', message: 'Attachment exceeds byte limit' });
      if (!document && !IMAGE_CONTENT_TYPES.some(type => type === sniffContentType({ bytes: bytes.value }))) return fail({ code: 'invalid_input', message: 'Unsupported image format' });
      return success({ value: { asset: asset.value, bytes: bytes.value } });
    },
    async save(input, options) {
      const context = checkContext({ context: input.context, options, scope: required.scope });
      if (!context.ok) return context;
      const asset = parseBoundary({ schema: assetSchema, input: input.asset });
      if (!asset.ok) return asset;
      if (asset.value.record.workspaceId !== required.scope.workspaceId) return fail({ code: 'forbidden', message: 'Asset scope mismatch' });
      return boundary({ context: input.context, operation: 'media.canonical.save', run: async () => saveCanonical({ deps, asset: asset.value }) }, optional);
    },
    async get(input, options) {
      const context = checkContext({ context: input.context, options, scope: required.scope });
      if (!context.ok) return context;
      if (!idSchema.safeParse(input.assetId).success) return fail({ code: 'invalid_input', message: 'Invalid asset ID' });
      return boundary({ context: input.context, operation: 'media.canonical.get', run: async () => {
        const result = await getMediaById({ deps, input: { workspaceId: required.scope.workspaceId, id: input.assetId } });
        if (result.media.id !== input.assetId) return fail({ code: 'unavailable', message: 'Canonical identity mismatch' });
        return projectAsset({ deps, record: result.media, scope: required.scope });
      } }, optional);
    },
    async findByDigest(input, options) {
      const context = checkContext({ context: input.context, options, scope: required.scope });
      if (!context.ok) return context;
      if (!digestSchema.safeParse(input.contentDigest).success) return fail({ code: 'invalid_input', message: 'Invalid digest' });
      return boundary({ context: input.context, operation: 'media.canonical.findByDigest', run: async () => {
        const records = await digestRecords({ deps, scope: required.scope, sha256: input.contentDigest });
        if (!records.ok) return records;
        const record = records.value.find(item => item.source.sha256 === input.contentDigest && item.status === 'active');
        if (!record) return success({ value: null });
        return projectAsset({ deps, record, scope: required.scope });
      } }, optional);
    },
    async list(input, options) {
      const context = checkContext({ context: input.context, options, scope: required.scope });
      if (!context.ok) return context;
      const query = parseBoundary({ schema: querySchema, input: input.query });
      if (!query.ok) return query;
      return boundary({ context: input.context, operation: 'media.canonical.list', run: async () => listPage({ deps, scope: required.scope, query: query.value }) }, optional);
    },
    async updateDetails(input, options) {
      const details = parseBoundary({ schema: detailsSchema, input: input.details });
      if (!details.ok) return details;
      return write({ input, options, operation: 'media.canonical.updateDetails', run: async id => {
        const result = await updateMediaMetadata({ deps, input: { ...id, ...details.value } });
        return projectAsset({ deps, record: result.media, scope: required.scope });
      } });
    },
    trash(input, options) {
      return write({ input, options, operation: 'media.canonical.trash', run: async id => {
        const result = await trashMedia({ deps, input: id });
        return projectAsset({ deps, record: result.media, scope: required.scope });
      } });
    },
    restore(input, options) {
      return write({ input, options, operation: 'media.canonical.restore', run: async id => restoreRecord({ deps, id, scope: required.scope }) });
    },
    purge(input, options) {
      return write({ input, options, operation: 'media.canonical.purge', run: async id => {
        const record = await deps.mediaRepo.findById(id);
        if (!record) return fail({ code: 'forbidden', message: 'Asset is absent or inaccessible' });
        await purgeReviewedRecord({ deps, id, ifVersion: input.ifVersion ?? record.version });
        return success({ value: undefined });
      } });
    },
  };
}
/** Keep Jini's eligibility checks and tombstone pass. The host deletes both row types with the same predicate. */
async function purgeReviewedRecord({ deps, id, ifVersion }: { deps: JiniMediaDependencies; id: { workspaceId: string; id: string };
  ifVersion: number }): Promise<void> {
  await purgeMedia({ input: id, deps: {
    ...deps, referenceCheck: noMediaReferences,
    // The guarded host write removes renditions and media together.
    renditionRepo: {
      async removeByAsset() {},
      listByAsset: input => deps.renditionRepo.listByAsset(input),
      findOne: input => deps.renditionRepo.findOne(input),
      save: record => deps.renditionRepo.save(record),
    },
    mediaRepo: {
      findById: input => deps.mediaRepo.findById(input),
      findBySlug: input => deps.mediaRepo.findBySlug(input),
      save: record => deps.mediaRepo.save(record),
      list: input => deps.mediaRepo.list(input),
      listBySha256: deps.mediaRepo.listBySha256?.bind(deps.mediaRepo),
      listPage: deps.mediaRepo.listPage?.bind(deps.mediaRepo),
      async remove(input) {
        const { applied } = await deps.mediaRepo.removeTrashed({ ...input, ifVersion });
        if (!applied) throw new MediaConflictError({ message: 'The file changed or is no longer available. Request a new approval.' });
      },
    },
  } });
}

/** OM has no embeds that point at an asset. Chat history keeps its message and loses the picture. */
const noMediaReferences = { async findReferences() { return []; } };
/** Jini has trash and purge but no restore; this mirrors trashMedia's write. NEEDS: Jini restoreMedia. */
async function restoreRecord(required: { deps: JiniMediaDependencies; id: { workspaceId: string; id: string }; scope: Scope }): Promise<Outcome<Asset>> {
  const { deps } = required;
  const record = await deps.mediaRepo.findById(required.id);
  if (!record) return fail({ code: 'forbidden', message: 'Asset is absent or inaccessible' });
  if (record.status === 'active') return projectAsset({ deps, record, scope: required.scope });
  const next = { ...record, status: 'active' as const, updatedAt: new Date(deps.clock.nowMs()).toISOString(), version: record.version + 1 };
  const { applied } = await deps.mediaRepo.saveIfVersion({ record: next, ifVersion: record.version });
  if (!applied) return fail({ code: 'conflict', message: 'The file changed or is no longer available.' });
  return projectAsset({ deps, record: next, scope: required.scope });
}
/** Save is immutable and requires source bytes. Evidence is not stored in Jini record rows. @complexity O(1) calls. */
async function saveCanonical(required: { deps: JiniMediaDependencies; asset: Asset }): Promise<Outcome<Asset>> {
  const { deps, asset } = required;
  if (asset.record.htmlAttributes && parseMediaHtmlAttributes({ text: asset.record.htmlAttributes }).error !== null) return fail({ code: 'invalid_input', message: 'Unsafe media attributes' });
  if (!await deps.blobStore.exists({ storageKey: asset.blob.storageKey })) return fail({ code: 'unavailable', message: 'Canonical source bytes are absent' });
  const previous = await deps.mediaRepo.findById({ workspaceId: asset.record.workspaceId, id: asset.record.id });
  if (previous && JSON.stringify(recordSchema.parse(previous)) !== JSON.stringify(asset.record)) return fail({ code: 'conflict', message: 'Canonical record is immutable' });
  const blob = await deps.blobRepo.findByHash({ workspaceId: asset.blob.workspaceId, sha256: asset.blob.sha256 });
  if (blob && JSON.stringify(blobSchema.parse(blob)) !== JSON.stringify(asset.blob)) return fail({ code: 'conflict', message: 'Canonical blob conflict' });
  if (!blob) await deps.blobRepo.save(structuredClone(asset.blob));
  if (!previous) await deps.mediaRepo.save(structuredClone(asset.record));
  return success({ value: structuredClone(asset) });
}
/** Parse upstream records and cap work before sorting/projecting. @complexity O(n log n); upstream list remains unpaginated. */
async function loadRecords(required: { deps: JiniMediaDependencies; scope: Scope; includeGroupedDocuments?: boolean }): Promise<Outcome<MediaRecord[]>> {
  const result = await listMedia({ deps: required.deps, input: { workspaceId: required.scope.workspaceId } });
  if (!Array.isArray(result.media)) return fail({ code: 'unavailable', message: 'Invalid canonical list' });
  if (result.media.length > 1000) return fail({ code: 'limit_exceeded', message: 'Canonical list exceeds 1,000 records' });
  const groupedDocuments = required.includeGroupedDocuments
    ? (await listMedia({ deps: required.deps, input: { workspaceId: required.scope.workspaceId, kind: 'document' } })).media.filter(row => row.folderId)
    : [];
  const records = recordSchema.array().max(1000).safeParse([...result.media, ...groupedDocuments]);
  if (!records.success) return fail({ code: 'unavailable', message: 'Invalid canonical records' });
  if (records.data.some(record => record.workspaceId !== required.scope.workspaceId)) return fail({ code: 'forbidden', message: 'Canonical scope mismatch' });
  records.data.sort((left, right) => left.id.localeCompare(right.id, 'en'));
  return success({ value: records.data });
}
/** Assemble from canonical Jini records without introducing an OM asset store. @complexity O(1). */
async function projectAsset(required: { deps: JiniMediaDependencies; record: MediaRecord; scope: Scope }): Promise<Outcome<Asset>> {
  if (required.record.workspaceId !== required.scope.workspaceId) return fail({ code: 'forbidden', message: 'Canonical scope mismatch' });
  const blob = await required.deps.blobRepo.findByHash({ workspaceId: required.scope.workspaceId, sha256: required.record.source.sha256 });
  const asset = assetSchema.safeParse({ record: required.record, blob, provenance: null });
  if (!asset.success) return fail({ code: 'unavailable', message: 'Invalid canonical asset' });
  return success({ value: asset.data });
}
async function digestRecords(required: { deps: JiniMediaDependencies; scope: Scope; sha256: string }): Promise<Outcome<MediaRecord[]>> {
  const { mediaRepo } = required.deps;
  if (!mediaRepo.listBySha256) return loadRecords(required);
  const { workspaceId } = required.scope;
  const rows = await mediaRepo.listBySha256({ workspaceId, sha256: required.sha256 });
  for (const row of rows.sort((a, b) => a.id.localeCompare(b.id, 'en'))) {
    if (row.status !== 'active' || row.kind === 'document' || row.source.private) continue;
    // The ownership index also names provisional chat uploads. Recheck visibility through the scoped reader.
    const visible = await mediaRepo.findById({ workspaceId, id: row.id });
    if (visible) return success({ value: [visible] });
  }
  return success({ value: [] });
}

type Listing = { deps: JiniMediaDependencies; scope: Scope; query: AssetQuery };

function matchesQuery({ record, query }: { record: MediaRecord; query: AssetQuery }): boolean {
  if (record.kind === 'document' ? !record.folderId : record.source.private) return false;
  if (record.status !== (query.status ?? 'active') || (query.folder && query.folder !== record.folderId)) return false;
  const search = query.query?.toLowerCase();
  return !search || [record.title, record.originalFilename ?? '', record.alt, record.caption, record.folderId].join(' ').toLowerCase().includes(search);
}

/** Stable ID keyset pages; inaccessible/invalid cursor IDs fail closed. */
async function selectRecords(required: Listing): Promise<Outcome<MediaRecord[]>> {
  const { query, scope, deps: { mediaRepo } } = required;
  const { workspaceId } = scope;
  if (query.cursor) {
    const anchor = await mediaRepo.findById({ workspaceId, id: query.cursor });
    if (!anchor || !matchesQuery({ record: anchor, query })) return fail({ code: 'forbidden', message: 'Cursor is absent or inaccessible' });
  }
  if (!mediaRepo.listPage) {
    const records = await loadRecords({ ...required, includeGroupedDocuments: true });
    if (!records.ok) return records;
    return success({ value: records.value.filter(record => matchesQuery({ record, query }) && (!query.cursor || record.id.localeCompare(query.cursor, 'en') > 0)) });
  }
  return collectPage(required);
}

async function collectPage({ scope, query, deps }: Listing): Promise<Outcome<MediaRecord[]>> {
  const selected: MediaRecord[] = [];
  let cursor = query.cursor ?? null;
  do {
    const page = await deps.mediaRepo.listPage!({ workspaceId: scope.workspaceId }, { cursor });
    const records = recordSchema.array().max(1000).parse(page.items);
    if (records.some(row => row.workspaceId !== scope.workspaceId)) return fail({ code: 'forbidden', message: 'Canonical scope mismatch' });
    const hasMore = records.some(record => {
      if (matchesQuery({ record, query })) selected.push(record);
      return selected.length > query.limit;
    });
    if (hasMore) return success({ value: selected });
    if (page.nextCursor && page.nextCursor === cursor) return fail({ code: 'unavailable', message: 'Media page did not advance' });
    cursor = page.nextCursor;
  } while (cursor);
  return success({ value: selected });
}

async function listPage(required: Listing): Promise<Outcome<AssetPage>> {
  const records = await selectRecords(required);
  if (!records.ok) return records;
  const selected = records.value.slice(0, required.query.limit);
  const items: Asset[] = [];
  for (const record of selected) {
    const asset = await projectAsset({ deps: required.deps, scope: required.scope, record });
    if (!asset.ok) return asset;
    items.push(asset.value);
  }
  const hasMore = selected.length < records.value.length;
  return success({ value: { items, cursor: hasMore ? selected[selected.length - 1].id : null } });
}
