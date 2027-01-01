import { AdminApiError } from '@jini-ai/core/admin-runtime';
import type { MediaApiPort, MediaAsset, MediaMetadataPatch } from '@jini-ai/admin/media';
import type { MediaDetails, MediaItem, Outcome } from '@open-marketing/contracts';
import type { StudioApiPort } from '../../../shared/api/index.js';

export type OwnerMediaApi = NonNullable<StudioApiPort['media']>;
type ListInput = { api: OwnerMediaApi; status: MediaItem['status']; cursor?: string; signal?: AbortSignal };

function value<T>(required: { result: Outcome<T> }): T {
  if (!required.result.ok) {
    const { code, message, retryable } = required.result.error;
    throw new AdminApiError({ status: retryable ? 503 : 400, message }, { code });
  }
  return required.result.value;
}

/** Marks a permanent delete the owner backed out of, so the page can tell it from a failure. */
export const purgeCancelled = 'Cancelled. Nothing was deleted.';

/** The server's own words (such as a collection limit) mean nothing to the owner. The status stays, so Jini still retries what it can. */
function listFailure({ error, signal }: { error: unknown; signal?: AbortSignal }) {
  if (signal?.aborted) return error;
  const status = error instanceof AdminApiError ? error.status : error instanceof TypeError ? 503 : 400;
  return new AdminApiError({ status, message: 'Could not load the latest list of media.' });
}

function adminAsset({ item }: { item: MediaItem }): MediaAsset {
  return { ...item, publicUrl: null, sha256: '', version: 1 };
}

/** The gallery and Overview use the same owner media pages. */
export async function listMediaStatus(required: ListInput): Promise<MediaItem[]> {
  const items: MediaItem[] = [];
  let cursor = required.cursor;
  for (let index = cursor ? 1 : 0; index < 10; index++) {
    const page = value({ result: await required.api.list({ status: required.status, cursor, signal: required.signal }) });
    items.push(...page.items);
    if (!page.cursor) return items;
    cursor = page.cursor;
  }
  throw new Error('Media list exceeds the workspace read limit');
}

function metadata(required: { item: MediaItem; patch: MediaMetadataPatch }): MediaDetails {
  const { item, patch } = required;
  return { title: patch.title ?? item.title, alt: patch.alt ?? item.alt, caption: patch.caption ?? item.caption, credit: patch.credit ?? item.credit };
}

/** Project the current owner-scoped records for the Admin controller, including both status tabs. */
export function createMediaAdminPort(required: { api: OwnerMediaApi; rows: Map<string, MediaItem>; trash: MediaApiPort['trash'] }): MediaApiPort {
  const { api, rows } = required;
  return {
    async list(_query, options) {
      const [active, trashed] = await Promise.all([
        listMediaStatus({ api, status: 'active', signal: options?.signal }),
        listMediaStatus({ api, status: 'trashed', signal: options?.signal }),
      ]).catch((error: unknown) => { throw listFailure({ error, signal: options?.signal }); });
      const items = [...active, ...trashed];
      rows.clear();
      for (const item of items) rows.set(item.id, item);
      return items.map(item => adminAsset({ item }));
    },
    async upload({ filename, dataBase64 }, options) {
      if (!api.upload) throw new Error('Media upload unavailable');
      return adminAsset({ item: value({ result: await api.upload({ filename, dataBase64, alt: options?.alt, signal: options?.signal }) }) });
    },
    async update({ id, patch }) {
      const item = rows.get(id);
      if (!item) throw new Error('Media unavailable');
      return adminAsset({ item: value({ result: await api.saveDetails({ id, details: metadata({ item, patch }) }) }) });
    },
    trash: required.trash,
    async restore({ id }) { return adminAsset({ item: value({ result: await api.restore({ id }) }) }); },
    async delete({ id }) {
      const result = await api.purge({ id });
      if (!result.ok && result.error.code === 'cancelled') return value({ result: { ok: false, error: { ...result.error, message: purgeCancelled } } });
      return value({ result });
    },
    originalUrl: api.contentUrl,
  };
}
