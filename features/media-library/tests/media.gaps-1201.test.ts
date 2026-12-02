import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  canonicalMediaRecordSchema,
  createJiniBlobStore,
  createJiniImageTransform,
  createJiniMediaAdapter,
  createMediaLibrary,
} from '../index.js';
import { bytes, context, dependencies, foreignContext, otherOwner, seedAsset, serviceFixture, value } from './fixtures.js';
import { importFixture } from './import-fixture.js';

it('enforces the upload MIME allowlist even for a digest already in the library', async () => {
  const { config, port } = importFixture();
  const { ports } = serviceFixture();
  const deps = config.dependencies;
  const service = createMediaLibrary({ ...ports, importer: port, media: createJiniMediaAdapter({ scope: context.scope, dependencies: deps }) });
  const original = await seedAsset({ deps });
  const asset = { context, bytes, filename: 'looks-like-jpeg.jpg' };

  expect(await service.uploadImage({ ...asset, contentTypes: ['image/jpeg'] })).toMatchObject({
    ok: false, error: { code: 'invalid_input' },
  });
  expect(value({ outcome: await service.uploadImage({ ...asset, contentTypes: ['image/png'] }) })).toEqual(original);
  expect(value({ outcome: await service.list({ context, query: { limit: 10 } }) }).items).toEqual([original]);
});

it('refuses an empty direct upload without publishing a media or blob record', async () => {
  const { config, port, requests } = importFixture();
  const workspaceId = context.scope.workspaceId;

  expect(await port.upload({
    context, bytes: new Uint8Array(), filename: 'empty.png', contentTypes: ['image/png'],
  })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(await config.dependencies.mediaRepo.list({ workspaceId })).toEqual([]);
  expect(await config.dependencies.blobRepo.list({ workspaceId })).toEqual([]);
  expect(requests).toEqual([]);
});

it('keeps a linked captions track when editing the display caption', async () => {
  const deps = dependencies();
  const asset = await seedAsset({ deps });
  const media = createJiniMediaAdapter({ scope: context.scope, dependencies: deps });
  const captions = { assetId: 'english-track', srclang: 'en-US', label: 'English (US)' };
  await deps.mediaRepo.save({ ...asset.record, captions });
  const input = { context, assetId: asset.record.id };

  expect(value({ outcome: await media.updateDetails({ ...input, details: { caption: 'Photo from the launch' } }) }).record)
    .toMatchObject({ caption: 'Photo from the launch', captions });
  expect(value({ outcome: await media.get(input) }).record)
    .toMatchObject({ caption: 'Photo from the launch', captions });
});

it('reads legacy and cleared captions and rejects malformed track metadata', async () => {
  const { record } = await seedAsset({ deps: dependencies() });
  const { captions: _captions, ...legacy } = record;
  expect(canonicalMediaRecordSchema.parse(legacy).captions).toBeUndefined();
  expect(canonicalMediaRecordSchema.parse({ ...legacy, captions: null }).captions).toBeNull();

  for (const captions of [
    { assetId: '', srclang: 'en' },
    { assetId: 'track', srclang: '' },
    { assetId: 'track', srclang: 'en', label: 1 },
    { assetId: 'track', srclang: 'en', url: 'https://example.com/track.vtt' },
  ]) {
    expect(canonicalMediaRecordSchema.safeParse({ ...legacy, captions }).success).toBe(false);
  }
});

it('publishes a rendition SHA-256 that matches its stored output bytes', async () => {
  const deps = dependencies();
  const asset = await seedAsset({ deps });
  const transforms = createJiniImageTransform({ scope: context.scope, dependencies: deps });
  const input = { context, request: { assetId: asset.record.id, placement: 'ad-square', presetVersion: 1 } };

  const { rendition } = value({ outcome: await transforms.crop(input) });
  const output = await deps.blobStore.get({ storageKey: rendition.storageKey });
  const sha256 = createHash('sha256').update(output).digest('hex');

  expect(sha256).not.toBe(asset.blob.sha256);
  expect(rendition.sha256).toBe(sha256);
  expect(rendition.storageKey).toBe(`ws/${context.scope.workspaceId}/blobs/${sha256.slice(0, 2)}/${sha256}`);
  expect(value({ outcome: await transforms.crop(input) }).rendition).toEqual(rendition);
});

// Regression: cached crops are refused when their bytes disagree with the recorded SHA-256.
it('refuses cached rendition bytes that disagree with the published SHA-256', async () => {
  const deps = dependencies();
  const asset = await seedAsset({ deps });
  const transforms = createJiniImageTransform({ scope: context.scope, dependencies: deps });
  const input = { context, request: { assetId: asset.record.id, placement: 'ad-square', presetVersion: 1 } };
  const { rendition } = value({ outcome: await transforms.crop(input) });
  const cached = await deps.blobStore.get({ storageKey: rendition.storageKey });
  const corrupted = Uint8Array.from(cached, byte => byte ^ 1);

  await deps.blobStore.put({
    workspaceId: context.scope.workspaceId, sha256: createHash('sha256').update(cached).digest('hex'), bytes: corrupted,
  });

  expect(await transforms.crop(input)).toMatchObject({ ok: false, error: { code: 'unavailable' } });
});

it('rejects foreign trash and purge and restores the original bytes and edited metadata', async () => {
  const { deps, ports } = serviceFixture();
  const asset = await seedAsset({ deps });
  const service = createMediaLibrary({ ...ports, media: createJiniMediaAdapter({ scope: context.scope, dependencies: deps }) });
  const input = { context, assetId: asset.record.id };
  const read = { ...input, maxBytes: bytes.byteLength };

  value({ outcome: await service.updateDetails({ ...input, details: { caption: 'Keep this caption' } }) });
  expect(await service.trash({ ...input, context: foreignContext })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(value({ outcome: await service.readImage(read) }).bytes).toEqual(bytes);

  value({ outcome: await service.trash(input) });
  expect(await service.purge({ ...input, context: otherOwner })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  value({ outcome: await service.restore(input) });
  expect(value({ outcome: await service.readImage(read) })).toMatchObject({
    asset: { record: { id: asset.record.id, status: 'active', caption: 'Keep this caption' }, blob: asset.blob },
    bytes,
  });
});

it('purges a trashed asset without deleting the source shared by an active asset', async () => {
  const deps = dependencies();
  const first = await seedAsset({ deps });
  const second = await seedAsset({ deps, filename: 'other.png' });
  const media = createJiniMediaAdapter({ scope: context.scope, dependencies: deps });
  const input = { context, assetId: first.record.id };

  expect(second.blob.storageKey).toBe(first.blob.storageKey);
  value({ outcome: await media.trash(input) });
  value({ outcome: await media.purge(input) });
  expect(await media.restore(input)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(value({ outcome: await media.read({ context, assetId: second.record.id, maxBytes: bytes.byteLength }) }))
    .toMatchObject({ asset: { blob: { status: 'active' } }, bytes });
});

it('rejects a malformed shard on read and removal while keeping canonical bytes available', async () => {
  const deps = dependencies();
  const asset = await seedAsset({ deps });
  const blobs = createJiniBlobStore({ scope: context.scope, store: deps.blobStore });
  const wrongShard = asset.blob.sha256.startsWith('00') ? 'ff' : '00';
  const storageKey = `ws/${context.scope.workspaceId}/blobs/${wrongShard}/${asset.blob.sha256}`;

  expect(await blobs.read({ context, storageKey })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(await blobs.remove({ context, storageKey })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(value({ outcome: await blobs.read({ context, storageKey: asset.blob.storageKey }) })).toEqual(bytes);
});

it('refuses a canonical media record whose blob key names another digest', async () => {
  const deps = dependencies();
  const asset = await seedAsset({ deps });
  const media = createJiniMediaAdapter({ scope: context.scope, dependencies: deps });
  const otherBytes = Uint8Array.of(1, 2, 3);
  const sha256 = createHash('sha256').update(otherBytes).digest('hex');
  const stored = await deps.blobStore.putIfAbsent({ workspaceId: context.scope.workspaceId, sha256, bytes: otherBytes });
  const record = { ...asset.record, id: 'wrong-blob', slug: 'wrong-blob' };

  expect(await media.save({ context, asset: { ...asset, record, blob: { ...asset.blob, storageKey: stored.storageKey } } }))
    .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(await media.get({ context, assetId: record.id })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(value({ outcome: await media.read({ context, assetId: asset.record.id, maxBytes: bytes.byteLength }) }).bytes)
    .toEqual(bytes);
});
