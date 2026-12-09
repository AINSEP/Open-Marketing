import { MEDIA_MAX_UPLOAD_BYTES, sniffContentType } from '@jini-ai/cms/media';
import type { StagedMediaFile } from '@jini-ai/cms/media';
import { assertAllowedSniffedContentType } from '@jini-ai/cms/media/site/upload-content-type';
import { addonAttachmentRefSchema, chatImageMaxBytes } from '@open-marketing/contracts';
import type { CallContext, CallOptions, ObserverPort, Outcome, Scope } from '@open-marketing/contracts';
import type { Asset } from './types.js';
import type { ImageInspectionPort, JiniMediaDependencies } from './ports.js';
import { createJiniMediaAdapter } from './jini-media.js';
import { uploadCanonical } from './import-upload.js';
import { boundary } from './boundary.js';
import { checkContext, fail, mediaFolderNameSchema, success } from './validation.js';

import { DEFAULT_IMAGE_LIMITS, IMAGE_CONTENT_TYPES, inspectBounded } from './image-inspection.js';

const rasterTypes = new Set<string>(IMAGE_CONTENT_TYPES);

export interface LibraryFileEffects {
  withStagedVideo<T>(required: { bytes: Uint8Array; contentType: string; sha256: string; use(staged: StagedMediaFile): Promise<T> }): Promise<T>;
  capturePoster(required: { storageKey: string; bytes: Uint8Array }, optional?: CallOptions): Promise<void>;
  readPoster(required: { storageKey: string }): Promise<Uint8Array | null>;
}

/** Owner library bytes share the canonical CMS repo while chat attachments keep their own admission rules. */
export function createJiniLibraryFiles(required: { scope: Scope; dependencies: JiniMediaDependencies; effects: LibraryFileEffects; inspection: ImageInspectionPort },
  optional?: { observer?: ObserverPort }) {
  const { dependencies: deps, scope, effects } = required;
  const media = createJiniMediaAdapter({ scope, dependencies: deps }, optional);
  return {
    get: media.get,
    async uploadLibraryFile(input: { context: CallContext; bytes: Uint8Array; filename: string; alt?: string }, options?: CallOptions): Promise<Outcome<Asset>> {
      const context = checkContext({ context: input.context, scope, options });
      if (!context.ok) return context;
      if (!addonAttachmentRefSchema.shape.name.safeParse(input.filename).success) return fail<never>({ code: 'invalid_input', message: 'Invalid filename' });
      return boundary({ context: input.context, operation: 'media.library.upload', run: async () => {
        const contentType = assertAllowedSniffedContentType({ bytes: input.bytes });
        const video = contentType.startsWith('video/');
        if (!video && !rasterTypes.has(contentType)) {
          return fail({ code: 'invalid_input', message: 'Unsupported media format' });
        }
        if (input.bytes.byteLength > (video ? MEDIA_MAX_UPLOAD_BYTES : chatImageMaxBytes)) {
          return fail({ code: 'limit_exceeded', message: 'Media exceeds upload size limit' });
        }
        const upload = { ...input, deps, contentType, options };
        if (!video) return uploadLibraryImage({ ...upload, inspection: required.inspection }, optional);
        const sha256 = deps.createHash('sha256').update(input.bytes).digest('hex');
        const result = await effects.withStagedVideo({ bytes: input.bytes, contentType, sha256,
          use: staged => uploadCanonical({ ...upload, bytes: undefined, staged }, optional) });
        if (result.ok) await effects.capturePoster({ storageKey: result.value.blob.storageKey, bytes: input.bytes }, options);
        return result;
      } }, optional);
    },
    /** Named Library grouping is separate from conversation attachments. CMS stores the folder on the private record. */
    async uploadBrowserFile(input: { context: CallContext; bytes: Uint8Array; filename: string; folderId: string }, options?: CallOptions): Promise<Outcome<Asset>> {
      const context = checkContext({ context: input.context, scope, options });
      if (!context.ok) return context;
      const folder = mediaFolderNameSchema.safeParse(input.folderId);
      if (!folder.success || !addonAttachmentRefSchema.shape.name.safeParse(input.filename).success || !/\.pdf$/i.test(input.filename)) {
        return fail({ code: 'invalid_input', message: 'Expected a PDF name and a Library folder name' });
      }
      return boundary({ context: input.context, operation: 'media.library.browser-import',
        run: () => uploadCanonical({ ...input, folderId: folder.data, deps, kind: 'document', options }, optional) }, optional);
    },
    async readLibraryFile(input: { context: CallContext; assetId: string; poster?: boolean }, options?: CallOptions): Promise<Outcome<{ bytes: Uint8Array; contentType: string }>> {
      const asset = await media.get(input, options);
      if (!asset.ok) return asset;
      const { blob, record } = asset.value;
      if (record.kind === 'document') return fail({ code: 'forbidden', message: 'Asset is absent or inaccessible' });
      return boundary({ context: input.context, operation: 'media.library.read', run: async () => {
        if (input.poster) {
          const bytes = record.source.contentType?.startsWith('video/') ? await effects.readPoster(blob) : null;
          return bytes ? success({ value: { bytes, contentType: 'image/jpeg' } }) : fail({ code: 'forbidden', message: 'Poster unavailable' });
        }
        const bytes = await deps.blobStore.get(blob);
        const contentType = sniffContentType({ bytes });
        if (deps.createHash('sha256').update(bytes).digest('hex') !== blob.sha256) return fail({ code: 'unavailable', message: 'Blob read integrity failed' });
        if (!rasterTypes.has(contentType) && !contentType.startsWith('video/')) {
          return fail({ code: 'invalid_input', message: 'Unsupported media format' });
        }
        return success({ value: { bytes, contentType } });
      } }, optional);
    },
  };
}

async function uploadLibraryImage(required: {
  context: CallContext; deps: JiniMediaDependencies; bytes: Uint8Array; filename: string; contentType: string; alt?: string;
  inspection: ImageInspectionPort; options?: CallOptions;
}, optional?: { observer?: ObserverPort }): Promise<Outcome<Asset>> {
  const inspected = await inspectBounded({ ...required, limits: DEFAULT_IMAGE_LIMITS });
  return inspected.ok ? uploadCanonical(required, optional) : inspected;
}
