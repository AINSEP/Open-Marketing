import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { MEDIA_MAX_UPLOAD_BYTES, blobStoreFromObjectStore } from '@jini-ai/cms/media';
import { createFfmpegVideoFrameExtractor } from '@jini-ai/cms/media/node';
import { createLocalFsObjectStore } from '@jini-ai/platform/object-store';
import { createGuardedFileReader, createNodeGuardedReaderFilesystem } from '@jini-ai/platform/fs/guarded-reader';
import type { BrowserFilesPort } from '@open-marketing/browser';
import type { CallOptions } from '@open-marketing/contracts';
import { localFailure } from './local-auth.js';
import type { LibraryFileEffects } from '@open-marketing/media-library';

/** Same key layout as the CMS local blob store, with Jini's digest-verified staged writer. */
export function createCatalogMediaFiles(required: { root: string }) {
  const { root } = required;
  const store = createLocalFsObjectStore({ rootDir: root });
  const blobs = blobStoreFromObjectStore({ store });
  const extractor = createFfmpegVideoFrameExtractor({});
  const posterKey = ({ storageKey }: { storageKey: string }) => storageKey + '.poster.jpg';

  const files: LibraryFileEffects = {
    async withStagedVideo({ bytes, contentType, sha256, use }) {
      await mkdir(root, { recursive: true });
      const staging = await mkdtemp(join(root, '.video-'));
      try {
        const path = join(staging, 'video');
        await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
        return await use({ path, root: staging, byteLength: bytes.byteLength, sha256, contentType,
          openChunks: (_required, options) => createReadStream(path, { signal: options?.signal }) });
      } finally { await rm(staging, { recursive: true, force: true }); }
    },
    async capturePoster(input, options) {
      const key = posterKey(input);
      try {
        if (await store.head({ key })) return;
        const timeout = AbortSignal.timeout(4000);
        const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
        const result = await extractor.extract({ bytes: input.bytes }, { frames: 1, signal });
        const frame = result.ok ? result.frames[0] : undefined;
        if (frame) await store.put({ key, bytes: frame.bytes }, { ifAbsent: true });
      } catch { /* A committed video remains playable with no poster. */ }
    },
    readPoster: input => store.get({ key: posterKey(input) }),
  };

  return { files, stageBrowserUpload: bindBrowserUploadFiles({ root }), blobStore: { ...blobs, async remove(input: { storageKey: string }) {
    await blobs.remove(input);
    await store.delete({ key: posterKey(input) });
  } } };
}

const staleUploadMs = 24 * 60 * 60 * 1000;

async function removeIfStale({ path, cutoff }: { path: string; cutoff: number }): Promise<void> {
  try {
    const info = await lstat(path);
    if (info.isDirectory() && info.mtimeMs < cutoff) await rm(path, { recursive: true, force: true });
  } catch { /* Sweep errors must never fail the upload. */ }
}

async function sweepStaleUploads({ uploadRoot }: { uploadRoot: string }): Promise<void> {
  const cutoff = Date.now() - staleUploadMs;
  try {
    for (const name of await readdir(uploadRoot)) {
      if (name.startsWith('file-')) await removeIfStale({ path: join(uploadRoot, name), cutoff });
    }
  } catch { /* Sweep errors must never fail the upload. */ }
}

/** Copy a bounded, digest-verified stream into a private per-call folder. */
function bindBrowserUploadFiles({ root }: { root: string }) {
  return async function stageBrowserUpload({ storageKey, sha256, filename, uploadRoot }: {
    storageKey: string; sha256: string; filename: string; uploadRoot: string;
  }, options?: CallOptions): ReturnType<BrowserFilesPort['localPath']> {
    const name = filename.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'upload';
    let folder: string | undefined;
    try {
      const reader = createGuardedFileReader({ rootPath: root, filesystem: createNodeGuardedReaderFilesystem({}),
        denyRules: { segments: new Set(), filenamePatterns: [] },
        limits: { maxFileBytes: MEDIA_MAX_UPLOAD_BYTES, binarySniffBytes: 4096, maxListedFiles: 1, maxWalkEntries: 1, maxWalkDepth: 1 },
      }, { descriptorRead: { rejectGrowth: true } });
      await mkdir(uploadRoot, { recursive: true, mode: 0o700 });
      await sweepStaleUploads({ uploadRoot });
      const staging = folder = await mkdtemp(resolve(uploadRoot, 'file-'));
      const store = createLocalFsObjectStore({ rootDir: staging });
      const write = await store.resolveStagedWriter?.({});
      if (!write) throw new Error('Staged writer unavailable');
      await reader.withGuardedBinaryStream({ relativePath: storageKey, maxBytes: MEDIA_MAX_UPLOAD_BYTES,
        consume: ({ length, chunks }) => write({ key: name, byteLength: length, sha256, openChunks: () => chunks }, options),
      }, options);
      return { ok: true, value: { path: join(staging, name), release: () => rm(staging, { recursive: true, force: true }) } };
    } catch {
      if (folder) await rm(folder, { recursive: true, force: true });
      return options?.signal?.aborted ? localFailure({ code: 'cancelled', message: 'Browser upload canceled.' })
        : localFailure({ message: 'Could not prepare the file for browser upload.' });
    }
  };
}
