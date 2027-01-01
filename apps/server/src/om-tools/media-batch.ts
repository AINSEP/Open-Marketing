import { unsentRefusal } from './unsent-refusal.js';
import { idSchema, parseBoundary, type AppError, type CallContext, type Outcome } from '@open-marketing/contracts';
import type { Asset, MediaLibrary } from '@open-marketing/media-library';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { mediaReviewVersion, recheckMediaRemoval } from './media-removal-review.js';
import { serviceDefinition } from './service-definition.js';

/** The media list pages at most 100, and the review must fit the 32 KB approval card. */
const maxItems = 100;
const assetIds = z.array(idSchema).min(1).max(maxItems).refine(ids => new Set(ids).size === ids.length, 'Choose distinct media items');
const batchInput = z.strictObject({ assetIds: assetIds.min(2).describe('Distinct media IDs selected for the reviewed batch.') });
const emptyInput = z.strictObject({});
const reviewSchema = z.strictObject({ ids: assetIds, names: z.array(z.string().min(1).max(4096)).min(1).max(maxItems),
    versions: mediaReviewVersion.array().min(1).max(maxItems) })
    .refine(({ ids, names, versions }) => ids.length === names.length && ids.length === versions.length, 'Every item needs a name and version');
type Review = z.infer<typeof reviewSchema>;
type MediaCall = { media: MediaLibrary; context: CallContext; signal?: AbortSignal };

export function mediaBatchDefinitions({ media }: { media?: MediaLibrary }): OmToolDefinition[] {
    if (!media) return [];
    const trash = { ...serviceDefinition({ name: 'om_media_trash_batch', schema: batchInput, policy: 'destructive',
        capability: `Move a group of selected media items to Trash.
Use when: You selected two to one hundred items to remove from the active library together.
Don't use when: You want to move just one item — use om_media_trash instead.
Arguments: Use assetIds from the Media list. Review either media assets or filed documents in one batch.
Returns: An object with moved IDs and failed items. Check both to see which moves completed.
Side effects: Moves only the reviewed items to Trash. It preserves them for restoration.
Fails when: An item is no longer active (conflict), the group mixes files with filed documents (invalid_input), or the review exceeds the size bound (limit_exceeded)`,
        invoke: async () => localFailure({ code: 'forbidden', message: 'A reviewed media batch is required' }) }),
        search: { keywords: ['bulk remove', 'trash photos', 'delete several files'],
            queries: ['Move these pictures to Trash together.', 'Can you take all of these selected files out of my Library?'] } };
    const empty = { ...serviceDefinition({ name: 'om_media_empty_trash', schema: emptyInput, policy: 'destructive',
        capability: `Permanently clear the contents of the media Trash after review.
Use when: You want to erase everything currently in Trash and the full list fits in one approval.
Don't use when: You only want to remove one trashed item — use om_media_purge instead.
Arguments: The tool loads the items itself and reviews at most 100 at once.
Returns: An object with removed IDs and individual failures. Check failed before assuming Trash is empty.
Side effects: Permanently deletes only the items frozen in the approval. Files added to Trash later are left alone.
Fails when: Trash is already empty (conflict), or there are too many items or too much review text (limit_exceeded)`,
        invoke: async () => localFailure({ code: 'forbidden', message: 'An exact Trash review is required' }) }),
        search: { keywords: ['empty trash', 'deleted files', 'permanent delete all'],
            queries: ['Empty all the deleted files from the library trash.', 'Can you permanently clear out the Library trash?'] } };
    return [{
        ...trash,
        prepareReview: input => prepareTrash({ ...input, media }),
        async invoke({ context, signal, reviewed }) {
            const review = parseBoundary({ schema: reviewSchema, input: reviewed?.arguments.trashBatch });
            if (!review.ok) return unsentRefusal({ result: review });
            const { succeeded, failed } = await applyBatch({ media, context, signal, review: review.value, remove: 'trash' });
            return { ok: true, value: { moved: succeeded, failed } };
        },
    }, {
        ...empty,
        prepareReview: input => prepareEmpty({ ...input, media }),
        async invoke({ context, signal, reviewed }) {
            const review = parseBoundary({ schema: reviewSchema, input: reviewed?.arguments.emptyTrash });
            if (!review.ok) return unsentRefusal({ result: review });
            const { succeeded, failed } = await applyBatch({ media, context, signal, review: review.value, remove: 'purge' });
            return { ok: true, value: { removed: succeeded, failed } };
        },
    }];
}

async function prepareTrash({ media, context, input, signal }: MediaCall & { input: unknown }) {
    const parsed = parseBoundary({ schema: batchInput, input });
    if (!parsed.ok) return parsed;
    const assets: Asset[] = [];
    for (const assetId of parsed.value.assetIds) {
        const found = await media.get({ context, assetId }, { signal });
        if (!found.ok) return found;
        const { record } = found.value;
        if (record.status !== 'active' || (record.kind === 'document' && !record.folderId))
            return localFailure<never>({ code: 'conflict', message: 'Choose items from the active library' });
        assets.push(found.value);
    }
    if (new Set(assets.map(({ record }) => record.kind === 'document')).size > 1)
        return localFailure<never>({ code: 'invalid_input', message: 'Select either media assets or filed documents for a batch' });
    const review = batchReview({ assets });
    return review.ok ? { ok: true as const, value: { trashBatch: review.value } } : review;
}

async function prepareEmpty({ media, context, input, signal }: MediaCall & { input: unknown }) {
    const parsed = parseBoundary({ schema: emptyInput, input });
    if (!parsed.ok) return parsed;
    const page = await media.list({ context, query: { status: 'trashed', limit: maxItems } }, { signal });
    if (!page.ok) return page;
    if (!page.value.items.length) return localFailure<never>({ code: 'conflict', message: 'Trash is empty' });
    if (page.value.cursor)
        return localFailure<never>({ code: 'limit_exceeded', message: 'Trash has too many items for one exact permanent deletion' });
    const review = batchReview({ assets: page.value.items });
    return review.ok ? { ok: true as const, value: { emptyTrash: review.value } } : review;
}

function batchReview({ assets }: { assets: readonly Asset[] }): Outcome<Review> {
    // Use the scoped record name and original filename from the single-item removal review.
    const review = { ids: assets.map(({ record }) => record.id),
        names: assets.map(({ record }) => record.title || record.originalFilename || 'Untitled media'),
        versions: assets.map(({ record }) => record.version) };
    if (Buffer.byteLength(JSON.stringify(review)) > 32_000)
        return localFailure({ code: 'limit_exceeded', message: 'These names exceed the approval size limit. Choose fewer items.' });
    return parseBoundary({ schema: reviewSchema, input: review });
}

/** Dispatch only the IDs frozen in the approved review. Each item's receipt survives failures in other items. */
async function applyBatch({ media, context, signal, review, remove }: MediaCall & { review: Review; remove: 'trash' | 'purge' }) {
    const succeeded: string[] = [];
    const failed: { id: string; name: string; error: Pick<AppError, 'code' | 'message'> }[] = [];
    for (const [index, assetId] of review.ids.entries()) {
        const current = await recheckMediaRemoval({ media, context, assetId, signal, version: review.versions[index] });
        const result = current.ok
            ? await media[remove]({ context, assetId, ifVersion: current.value }, { signal }).catch(() => localFailure({ code: 'unavailable', message: 'Item outcome could not be verified' }))
            : current;
        if (result.ok) succeeded.push(assetId);
        else failed.push({ id: assetId, name: review.names[index], error: { code: result.error.code, message: result.error.message.slice(0, 160) } });
    }
    return { succeeded, failed };
}
