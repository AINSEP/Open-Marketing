import { failedWithCause } from "@open-marketing/contracts";
import type { BrowserActReceipt, CallContext, CallOptions, ClockPort, IdPort, Outcome } from '@open-marketing/contracts';

type BrowserDownload = NonNullable<BrowserActReceipt['observed']['download']>;
type DownloadSource = BrowserDownload & { openBytes?(input: { maxBytes: number }): Promise<Uint8Array | null> };
type Upload = (required: { context: CallContext; bytes: Uint8Array; filename: string; folderId: string }, optional?: CallOptions)
  => Promise<Outcome<{ assetId: string; sha256: string }>>;

const maxBytes = 4 * 1024 * 1024;
const maxHandles = 64;
const lifetimeMs = 10 * 60 * 1000;
type Entry = { authority: string; expires: number; name: string; bytes: number; openBytes: NonNullable<DownloadSource['openBytes']> };

function authority({ context }: { context: CallContext }): string | null {
  const { scope, principal } = context;
  if (principal.kind === 'service') return null;
  if (principal.kind === 'owner' && principal.ownerId !== scope.ownerId) return null;
  const principalKey = principal.kind === 'owner' ? ['owner', principal.ownerId] : ['agent', principal.agentInstanceId, principal.runId];
  return JSON.stringify([scope.ownerId, scope.workspaceId, principalKey]);
}

function denied(): Outcome<never> {
  return { ok: false, error: { code: 'forbidden', message: 'Download handle is unavailable. Download the PDF again in this run.', retryable: false } };
}

/** The backend's reader stays private. Only the exact attended scope and principal can redeem a handle once. */
export function createBrowserDownloadHandoff(required: { ids: IdPort; clock: ClockPort; upload: Upload }) {
  const downloads = new Map<string, Entry>();
  return {
    stage({ context, receipt }: { context: CallContext; receipt: BrowserActReceipt }): BrowserActReceipt {
      const candidate: DownloadSource | undefined = receipt.observed.download;
      if (!candidate) return receipt;
      const { name, bytes, mediaId, openBytes } = candidate;
      const download = { name, bytes, ...(mediaId ? { mediaId } : {}) };
      const scope = authority({ context });
      const eligible = scope && typeof openBytes === 'function' && receipt.status !== 'unknown'
        && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= maxBytes && /^[\w .()-]{1,155}\.pdf$/i.test(name);
      if (!eligible) return { ...receipt, observed: { ...receipt.observed, download } };
      const handle = required.ids.next({});
      downloads.set(handle, { authority: scope, expires: required.clock.now({}) + lifetimeMs, name, bytes, openBytes });
      if (downloads.size > maxHandles) downloads.delete(downloads.keys().next().value!);
      const staged = { ...download, handle };
      return { ...receipt, observed: { ...receipt.observed, download: staged } };
    },
    async importFile({ context, handle, folder }: { context: CallContext; handle: string; folder: string }, options?: CallOptions) {
      const entry = downloads.get(handle);
      if (!entry || entry.authority !== authority({ context }) || entry.expires <= required.clock.now({}) || options?.signal?.aborted) return denied();
      downloads.delete(handle);
      let bytes: Awaited<ReturnType<typeof entry.openBytes>>;
      try { bytes = await entry.openBytes({ maxBytes }); }
      catch (error) { return failedWithCause({ outcome: denied(), error }); }
      if (bytes?.byteLength !== entry.bytes || options?.signal?.aborted) return denied();
      const saved = await required.upload({ context, bytes, filename: entry.name, folderId: folder }, options);
      return saved.ok ? { ok: true as const, value: { ...saved.value, folder, name: entry.name, bytes: entry.bytes } } : saved;
    },
  };
}
export type BrowserDownloadHandoff = ReturnType<typeof createBrowserDownloadHandoff>;
