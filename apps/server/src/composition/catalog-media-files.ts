import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { blobStoreFromObjectStore } from '@jini-ai/cms/media';
import { createFfmpegVideoFrameExtractor } from '@jini-ai/cms/media/node';
import { createLocalFsObjectStore } from '@jini-ai/platform/object-store';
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

  return { files, blobStore: { ...blobs, async remove(input: { storageKey: string }) {
    await blobs.remove(input);
    await store.delete({ key: posterKey(input) });
  } } };
}
