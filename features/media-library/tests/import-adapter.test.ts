import { createHash } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { MEDIA_MAX_UPLOAD_BYTES } from '@jini-ai/cms/media';
import { MediaImportValidationError } from '@jini-ai/cms/media/import';
import { chatDocumentMaxBytes, chatImageMaxBytes } from '@open-marketing/contracts';
import { createImageInspectionAdapter, createJiniGuardedAssetImport, createJiniMediaAdapter, createMemoryImageInspection, createMemoryGuardedAssetImport, createMediaLibrary } from '../index.js';
import { bytes, context, digest, foreignContext, provenance, serviceFixture, value } from './fixtures.js';
import { imageResponse, importFixture, sourceUrl } from './import-fixture.js';

const request = { sourceUrl, operationId: 'operation', expectedDigest: digest, provenance };

it('published ingestion attributes the canonical asset and forwards bounded correlated egress', async () => {
  const { config, requests } = importFixture(); const controller = new AbortController();
  const port = createJiniGuardedAssetImport(config, { maxBytes: 1024, timeoutMs: 4000 });
  const result = value({ outcome: await port.import({ context: { ...context, runId: 'run' }, request }, { signal: controller.signal }) });
  expect(result.record.createdBy).toBe('owner'); expect(result.provenance).toEqual(provenance);
  expect(requests).toHaveLength(1);
  expect(requests[0].request).toEqual({ method: 'GET', url: sourceUrl, maxResponseBytes: 1024, timeoutMs: 4000,
    totalDeadlineMs: 4000, signal: controller.signal, headers: { Accept: 'image/png, image/jpeg, image/webp, image/gif, image/avif',
      'x-correlation-id': 'correlation', 'x-trace-id': 'trace', 'x-run-id': 'run' } });
  expect(await config.dependencies.blobStore.get({ storageKey: result.blob.storageKey })).toEqual(bytes);
});
it('imports explicitly selected local images for the scoped owner', async () => {
  const fixture = importFixture();
  const send = vi.fn(async () => ({ ...imageResponse, finalUrl: 'http://127.0.0.1:8080/image.png' }));
  const localClient = vi.fn(() => ({ send }));
  const port = createJiniGuardedAssetImport({ ...fixture.config, localClient,
    outboundGuard: { send: input => input.httpClient.send({ request: input.request }) } });
  const local = { ...request, sourceUrl: 'http://127.0.0.1:8080/image.png', allowLocal: true };
  expect(await port.import({ context: { ...context, principal: { kind: 'agent', runId: 'run', agentInstanceId: 'fixture' } }, request: local }))
    .toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(send).not.toHaveBeenCalled();
  expect(await port.import({ context, request: local })).toMatchObject({ ok: true });
  expect(localClient).toHaveBeenCalledWith({ url: new URL(local.sourceUrl), host: '127.0.0.1' });
  expect(send).toHaveBeenCalledTimes(1);
});

it('MIME comes from actual bytes, ignoring a hostile header and filename', async () => {
  const fixture = importFixture(); fixture.reply({ response: { ...imageResponse, headers: { 'content-type': 'text/html' }, finalUrl: 'https://example.com/page.html' } });
  const imported = value({ outcome: await fixture.port.import({ context, request }) });
  expect(imported.record.title).toBe('page');
  expect(await fixture.config.dependencies.blobStore.get({ storageKey: imported.blob.storageKey })).toEqual(bytes);
});
it('reports confirmed 404, size and format refusals before any canonical publication', async () => {
  const responses = [
    { response: { ...imageResponse, status: 404, bodyText: 'opaque-remote-body' }, code: 'invalid_input', message: 'Image source returned HTTP 404. Request a fresh URL.' },
    { response: { ...imageResponse, bodyBytes: undefined }, code: 'invalid_input', message: 'Image source did not return a supported image' },
    { response: { ...imageResponse, bodyBytesTruncated: true }, code: 'limit_exceeded', message: 'Image exceeds the import size limit' },
    { response: { ...imageResponse, bodyBytes: Uint8Array.from(Buffer.from('<html>not an image</html>')) }, code: 'invalid_input', message: 'Image source did not return a supported image' },
  ];
  for (const { response, code, message } of responses) {
    const fixture = importFixture(); fixture.reply({ response });
    expect(await fixture.port.import({ context, request })).toMatchObject({ ok: false, error: { code, message, retryable: false } });
    expect(await fixture.config.dependencies.mediaRepo.list({ workspaceId: 'workspace' })).toEqual([]);
    expect(await fixture.config.dependencies.blobRepo.list({ workspaceId: 'workspace' })).toEqual([]);
  }
  const fixture = importFixture(); const port = createJiniGuardedAssetImport(fixture.config, { maxBytes: bytes.byteLength - 1 });
  expect(await port.import({ context, request })).toMatchObject({ ok: false, error: { code: 'limit_exceeded', message: 'Image exceeds the import size limit' } });
  expect(await fixture.config.dependencies.blobStore.exists({ storageKey: `ws/workspace/blobs/${digest.slice(0, 2)}/${digest}` })).toBe(false);
});
it('precise byte completeness accepts intact binary despite clipped unused text', async () => {
  const fixture = importFixture(); fixture.reply({ response: { ...imageResponse, bodyTruncated: true, bodyBytesTruncated: false } });
  expect((await fixture.port.import({ context, request })).ok).toBe(true);
});
it('a guard refusal or unfollowed redirect cannot publish records or bypass the guard', async () => {
  const fixture = importFixture();
  const send = vi.fn().mockRejectedValue(new MediaImportValidationError({ message: 'Redirect destination rejected' }));
  const port = createJiniGuardedAssetImport({ ...fixture.config, outboundGuard: { send } });
  expect(await port.import({ context, request })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(send).toHaveBeenCalledTimes(1);
  expect(await fixture.config.dependencies.mediaRepo.list({ workspaceId: 'workspace' })).toEqual([]);
  fixture.reply({ response: { ...imageResponse, status: 302, headers: { location: 'http://169.254.169.254/' } } });
  expect(await fixture.port.import({ context, request })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(fixture.requests).toHaveLength(1);
  expect(await fixture.config.dependencies.blobRepo.list({ workspaceId: 'workspace' })).toEqual([]);
});
it('tainted replies and invalid final URLs fail closed', async () => {
  for (const response of [{ ...imageResponse, status: NaN }, { ...imageResponse, finalUrl: 'https://user:secret@example.com/image.png' }]) {
    const fixture = importFixture(); fixture.reply({ response });
    expect((await fixture.port.import({ context, request })).ok).toBe(false);
    expect(await fixture.config.dependencies.mediaRepo.list({ workspaceId: 'workspace' })).toEqual([]);
  }
});
it('decoded edge and animation limits apply before byte storage', async () => {
  for (const image of [{ width: 8001, height: 1, frames: 1 }, { width: 1, height: 1, frames: 2 }]) {
    const fixture = importFixture();
    const inspection = createMemoryImageInspection({ scope: context.scope, fixtures: [{ bytes, contentType: 'image/png', image }] });
    const port = createJiniGuardedAssetImport({ ...fixture.config, inspection });
    expect(await port.import({ context, request })).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
    expect(await fixture.config.dependencies.blobRepo.list({ workspaceId: 'workspace' })).toEqual([]);
  }
});
it('abort during decode prevents publication and decoder mutation cannot change imported bytes', async () => {
  const fixture = importFixture(); const controller = new AbortController();
  const inspection = createImageInspectionAdapter({ scope: context.scope, async decode(input) {
    input.bytes.fill(0); controller.abort(); return { width: 1, height: 1, frames: 1 };
  } });
  const port = createJiniGuardedAssetImport({ ...fixture.config, inspection });
  expect(await port.import({ context, request }, { signal: controller.signal })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  expect(await fixture.config.dependencies.mediaRepo.list({ workspaceId: 'workspace' })).toEqual([]);
  expect(value({ outcome: await fixture.port.import({ context, request }) }).blob.sha256).toBe(digest);
});
it('foreign contexts, invalid bounds and pre-aborted requests never reach egress', async () => {
  const fixture = importFixture(); const controller = new AbortController(); controller.abort();
  expect(await fixture.port.import({ context: foreignContext, request })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(await fixture.port.import({ context, request }, { signal: controller.signal })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
  const invalid = createJiniGuardedAssetImport(fixture.config, { imageLimits: { maxEdge: 9000, maxPixels: 1000, maxFrames: 1 } });
  expect(await invalid.import({ context, request })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(fixture.requests).toEqual([]);
});
it('failure after rendition save rolls back only the new media rows and tombstones unreferenced content', async () => {
  const fixture = importFixture(); const deps = fixture.config.dependencies;
  const save = deps.renditionRepo.save.bind(deps.renditionRepo);
  deps.renditionRepo.save = async record => { await save(record); throw new Error('Ambiguous rendition publication'); };
  expect(await fixture.port.import({ context, request })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  expect(await deps.mediaRepo.list({ workspaceId: 'workspace' })).toEqual([]);
  const blob = await deps.blobRepo.findByHash({ workspaceId: 'workspace', sha256: digest });
  expect(blob?.status).toBe('tombstoned'); expect(await deps.blobStore.get({ storageKey: blob!.storageKey })).toEqual(bytes);
  deps.renditionRepo.save = save;
  const imported = value({ outcome: await fixture.port.import({ context, request }) });
  expect(await deps.renditionRepo.listByAsset({ workspaceId: 'workspace', assetId: imported.record.id })).toHaveLength(1);
  expect(await deps.mediaRepo.list({ workspaceId: 'workspace' })).toEqual([imported.record]);
});
it('failure during blob-row publication tombstones the new row without deleting content', async () => {
  const fixture = importFixture(); const repo = fixture.config.dependencies.blobRepo; const save = repo.save.bind(repo);
  let firstSave = true;
  repo.save = async record => { await save(record); if (firstSave) { firstSave = false; throw new Error('Blob row committed then failed'); } };
  expect(await fixture.port.import({ context, request })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  expect(await repo.findByHash({ workspaceId: 'workspace', sha256: digest })).toMatchObject({ status: 'tombstoned' });
  expect(await fixture.config.dependencies.mediaRepo.list({ workspaceId: 'workspace' })).toEqual([]);
});
it('service evidence survives rejected ingress and later successful association', async () => {
  const fixture = importFixture(); const { ports } = serviceFixture();
  const service = createMediaLibrary({ ...ports, importer: fixture.port,
    media: createJiniMediaAdapter({ scope: context.scope, dependencies: fixture.config.dependencies }) });
  fixture.reply({ response: { ...imageResponse, bodyBytesTruncated: true } });
  expect((await service.importAsset({ context, request })).ok).toBe(false);
  expect(value({ outcome: await ports.repo.evidence({ context, operationId: 'operation' }) }).provenance).toEqual([{ provenance }]);
  fixture.reply({ response: imageResponse });
  const asset = value({ outcome: await service.importAsset({ context, request }) });
  expect(value({ outcome: await ports.repo.evidence({ context, operationId: 'operation' }) }).provenance).toEqual([{ provenance, assetId: asset.record.id }]);
});

const chatTypes = ['image/png', 'image/jpeg', 'image/webp'];
it('direct image uploads reject ZIP, GIF, oversize and unsafe names before storage', async () => {
  const fixture = importFixture();
  for (const input of [
    { bytes: new Uint8Array([80, 75, 3, 4]), filename: 'archive.zip' },
    { bytes: new TextEncoder().encode('GIF89a'), filename: 'image.gif' },
    { bytes: new Uint8Array(chatImageMaxBytes + 1), filename: 'large.png' },
    { bytes, filename: 'bad\0name.png' },
  ]) expect((await fixture.port.upload({ context, contentTypes: chatTypes, ...input })).ok).toBe(false);
  expect(await fixture.config.dependencies.mediaRepo.list({ workspaceId: 'workspace' })).toEqual([]);
  expect(await fixture.config.dependencies.blobRepo.list({ workspaceId: 'workspace' })).toEqual([]);
  expect(fixture.requests).toEqual([]);
});

it('admits guarded documents at the CMS ceiling and refuses empty, oversized, and renamed executable bytes', async () => {
  const fixture = importFixture();
  const upload = { context, kind: 'document' as const, contentTypes: chatTypes };
  const encode = new TextEncoder();
  for (const [filename, contents] of [
    ['empty.txt', ''], ['program.exe', 'plain text'], ['renamed.txt', 'MZ\0fixture'],
    ['renamed.md', '#!/bin/sh\n'], ['renamed.pdf', 'MZ executable'], ['bad.json', '{'],
  ]) {
    expect(await fixture.port.upload({ ...upload, filename, bytes: encode.encode(contents) })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  }
  expect(await fixture.port.upload({ ...upload, filename: 'large.csv', bytes: new Uint8Array(chatDocumentMaxBytes + 1) })).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
  expect(await fixture.config.dependencies.mediaRepo.list({ workspaceId: context.scope.workspaceId })).toEqual([]);
  const bytesAtCap = new Uint8Array(MEDIA_MAX_UPLOAD_BYTES).fill(97);
  const first = value({ outcome: await fixture.port.upload({ ...upload, filename: 'private.markdown', bytes: bytesAtCap }) });
  const second = value({ outcome: await fixture.port.upload({ ...upload, filename: 'same-bytes.txt', bytes: bytesAtCap }) });
  expect(first.record).toMatchObject({ kind: 'document', originalFilename: 'private.markdown', source: { contentType: 'text/markdown' } });
  expect(second.record.id).not.toBe(first.record.id);
  expect(second.blob.sha256).toBe(first.blob.sha256);
  const persisted = await fixture.config.dependencies.blobStore.get({ storageKey: first.blob.storageKey });
  expect(persisted).not.toBeNull();
  expect(Buffer.compare(persisted!, bytesAtCap)).toBe(0);
  const media = createJiniMediaAdapter({ scope: context.scope, dependencies: fixture.config.dependencies });
  expect(await media.read({ context, assetId: first.record.id, maxBytes: chatImageMaxBytes })).toMatchObject({ ok: false });
  expect(await media.read({ context: foreignContext, assetId: first.record.id, maxBytes: chatImageMaxBytes, includeDocuments: true })).toMatchObject({ ok: false });
});
it.each(['adapter', 'memory'] as const)('direct image admission rejects animation/over-edge inputs and deduplicates concurrent uploads / %s', async adapter => {
  const fixture = importFixture();
  for (const image of [{ width: 8001, height: 1, frames: 1 }, { width: 1, height: 1, frames: 2 }]) {
    const inspection = createMemoryImageInspection({ scope: context.scope, fixtures: [{ bytes, contentType: 'image/png', image }] });
    const port = createJiniGuardedAssetImport({ ...fixture.config, inspection });
    expect(await port.upload({ context, bytes, filename: 'image.png', contentTypes: chatTypes })).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
  }
  expect(await fixture.config.dependencies.mediaRepo.list({ workspaceId: 'workspace' })).toEqual([]);
  const port = adapter === 'adapter' ? fixture.port : createMemoryGuardedAssetImport({ scope: context.scope, dependencies: fixture.config.dependencies, fixtures: [{ sourceUrl, bytes, image: { width: 1, height: 1, frames: 1 } }] });
  const results = await Promise.all(['one.png', 'two.png'].map(filename => port.upload({ context, bytes, filename, contentTypes: chatTypes })));
  const assets = results.map(outcome => value({ outcome }));
  expect(assets[0].record.id).toBe(assets[1].record.id);
  expect(await fixture.config.dependencies.mediaRepo.list({ workspaceId: 'workspace' })).toHaveLength(1);
  expect(fixture.requests).toEqual([]);
});

it('stores screenshot-sized uploads as canonical searchable assets with a digest', async () => {
 const fixture = importFixture(); const screenshot = new Uint8Array(2_000_000); screenshot.set(bytes);
 const inspection = createMemoryImageInspection({ scope: context.scope, fixtures: [{ bytes: screenshot, contentType: 'image/png', image: { width: 1920, height: 1080, frames: 1 } }] });
 const port = createJiniGuardedAssetImport({ ...fixture.config, inspection });
 const asset = value({ outcome: await port.upload({ context, bytes: screenshot, filename: 'screen.png', contentTypes: chatTypes }) });
 expect(asset.blob.sha256).toBe(createHash('sha256').update(screenshot).digest('hex'));
 expect(await fixture.config.dependencies.mediaRepo.list({ workspaceId: context.scope.workspaceId })).toEqual([expect.objectContaining({ id: asset.record.id })]);
});

it('imports a CDN URL without an agent-known digest and deduplicates computed content', async () => {
  const fixture = importFixture();
  const { expectedDigest: _digest, ...unknownDigest } = request;
  const first = value({ outcome: await fixture.port.import({ context, request: unknownDigest }) });
  const second = value({ outcome: await fixture.port.import({ context, request: unknownDigest }) });
  expect(first.blob.sha256).toBe(digest);
  expect(second.record.id).toBe(first.record.id);
  expect(await fixture.config.dependencies.mediaRepo.list({ workspaceId: 'workspace' })).toHaveLength(1);
  expect(await fixture.port.import({ context, request: { ...request, expectedDigest: 'f'.repeat(64) } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
});

it('first URL import records canonical URL origin and dedupe preserves the existing source', async () => {
  const fixture = importFixture();
  const { expectedDigest: _digest, ...unknownDigest } = request;
  fixture.reply({ response: { ...imageResponse, finalUrl: 'https://cdn.example.com/first.png?signature=secret-one#private' } });
  const first = value({ outcome: await fixture.port.import({ context, request: unknownDigest }) });
  expect(first.record.source.provenance).toEqual({ kind: 'url', url: 'https://cdn.example.com/first.png' });
  expect(first.provenance).toEqual(provenance);
  fixture.reply({ response: { ...imageResponse, finalUrl: 'https://cdn.example.com/second.png?signature=secret-two' } });
  const differentRights = { ...provenance, operationId: 'second-import', rights: { ...provenance.rights, evidenceId: 'other-rights' } };
  const second = value({ outcome: await fixture.port.import({ context, request: { ...unknownDigest, operationId: 'second-import', provenance: differentRights } }) });
  expect(second.record).toEqual(first.record);
  expect(second.provenance).toEqual(differentRights);
  expect(fixture.requests).toHaveLength(2);
});
