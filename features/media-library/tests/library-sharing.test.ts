import { expect, it, vi } from 'vitest';
import { chatImageMaxBytes } from '@open-marketing/contracts';
import { createJiniLibraryFiles } from '../src/library-files.js';
import { createMediaSharing, type MediaShareProvider } from '../src/media-sharing.js';
import { createMediaShareStore } from '../src/media-share-store.js';
import { bytes, clock, context, digest, foreignContext, value } from './fixtures.js';
import { importFixture } from './import-fixture.js';
import { sqlFixture } from './sql-fixture.js';

function files() {
  const { config } = importFixture();
  return createJiniLibraryFiles({ ...config, effects: {
    async withStagedVideo() { throw new Error('Unexpected video'); },
    async capturePoster() { throw new Error('Unexpected capture'); },
    async readPoster() { return null; },
  } });
}
const image = { context, filename: 'photo.png', bytes };

it('stores inspected images, enforces size and workspace and keeps documents separate', async () => {
  const media = files();
  const asset = value({ outcome: await media.uploadLibraryFile(image) });
  const target = { context, assetId: asset.record.id };
  expect(value({ outcome: await media.readLibraryFile(target) })).toEqual({ bytes, contentType: 'image/png' });
  expect(await media.readLibraryFile({ ...target, poster: true })).toMatchObject({ error: { code: 'forbidden' } });
  expect(await media.readLibraryFile({ ...target, context: foreignContext })).toMatchObject({ ok: false });
  const large = new Uint8Array(chatImageMaxBytes + 1);
  large.set(bytes);
  expect(await media.uploadLibraryFile({ ...image, bytes: large })).toMatchObject({ error: { code: 'limit_exceeded' } });
  expect(await media.uploadBrowserFile({ ...image, folderId: 'Reports' })).toMatchObject({ error: { code: 'invalid_input' } });
  const pdf = value({ outcome: await media.uploadBrowserFile({ context, folderId: 'Reports', filename: 'report.pdf',
    bytes: new TextEncoder().encode('%PDF-1.4\n%%EOF') }) });
  expect(pdf.record.folderId).toBe('Reports');
  expect(await media.readLibraryFile({ context, assetId: pdf.record.id })).toMatchObject({ error: { code: 'forbidden' } });
});

async function sharing() {
  const media = files();
  const asset = value({ outcome: await media.uploadLibraryFile(image) });
  const target = { context, mediaId: asset.record.id, provider: 'storage' };
  const db = await sqlFixture();
  const store = createMediaShareStore({ db: db.db });
  const url = 'https://example.test/view';
  const provider: MediaShareProvider = {
    id: target.provider, label: 'Storage', priority: 1, expiry: true,
    upload: vi.fn(async () => 'remote'),
    async publish({ expiresAt }) {
      expect(await store.find(target)).toMatchObject({ remoteRef: 'remote', url: null });
      return { url, expiresAt };
    },
    revoke: vi.fn(async () => {}),
  };
  const token = vi.fn(async () => ({ ok: true as const, value: 'fixture-token' }));
  const service = createMediaSharing({ media, clock, store, providers: [provider], locked: input => input.work(),
    connections: { current: async () => 'connection', token },
    jobs: { async run({ reserve, work }) {
      if (reserve) expect(await store.reserve(reserve)).toBe(true);
      return work();
    } },
  });
  return { target, service, store, provider, url, dispose: db.dispose, token };
}

it('persists the reviewed expiry, blocks purge and revokes the recorded upload once', async ({ onTestFinished }) => {
  const { service, target, provider, store, url, dispose } = await sharing();
  onTestFinished(dispose);
  const review = value({ outcome: await service.prepare({ ...target, expiry: 7 }) });
  expect(review).toMatchObject({ sha256: digest, expiresAt: 604801000, connectionId: 'connection' });
  const request = { ...target, review, operationId: 'publish', reviewedDigest: digest };
  expect(await service.create(request)).toEqual({ ok: true, value: { provider: 'storage', url, expiresAt: review.expiresAt } });
  expect(provider.upload).toHaveBeenCalledWith(expect.objectContaining({ bytes, contentType: 'image/png',
    trace: { 'x-om-correlation-id': 'correlation', 'x-om-trace-id': 'trace' } }));
  expect(await store.list({ ...target, context: foreignContext })).toEqual([]);
  expect(await service.status(target)).toMatchObject({ value: { shares: [{ url, expiresAt: review.expiresAt }] } });
  expect(await service.prepare(target)).toMatchObject({ error: { code: 'conflict' } });
  const work = vi.fn(async () => ({ ok: true as const, value: undefined }));
  expect(await service.guardPurge({ ...target, work })).toMatchObject({ error: { code: 'conflict' } });
  expect(work).not.toHaveBeenCalled();
  const revoke = { ...target, operationId: 'stop' };
  expect(await service.revoke(revoke)).toMatchObject({ value: { revoked: true } });
  expect(await service.revoke(revoke)).toMatchObject({ value: { revoked: true } });
  expect(provider.revoke).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ remoteRef: 'remote', url }));
  expect(await store.find(target)).toBeNull();
  await service.guardPurge({ ...target, work });
  expect(work).toHaveBeenCalledOnce();
});

it('refuses changed or expired reviews before token lookup and rejects lost reservations', async ({ onTestFinished }) => {
  const { service, target, token, provider, store, dispose } = await sharing();
  onTestFinished(dispose);
  const review = value({ outcome: await service.prepare(target) });
  const input = { ...target, operationId: 'publish', reviewedDigest: digest };
  expect(await service.create({ ...input, review: { ...review, expiresAt: 1000 } })).toMatchObject({ error: { code: 'expired' } });
  expect(await service.create({ ...input, review: { ...review, sha256: '0'.repeat(64) } })).toMatchObject({ error: { code: 'forbidden' } });
  expect(token).not.toHaveBeenCalled();
  expect(provider.upload).not.toHaveBeenCalled();
  await expect(store.uploaded({ ...input, remoteRef: 'missing' })).rejects.toThrow('reservation was lost');
});
