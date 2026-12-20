import { idSchema, parseBoundary, type AppError, type CallContext, type Outcome } from '@open-marketing/contracts';
import type { Asset, MediaLibrary } from '@open-marketing/media-library';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition } from './service-definition.js';

const maxItems = 25;
const assetIds = z.array(idSchema).min(1).max(maxItems).refine(ids => new Set(ids).size === ids.length, 'Choose distinct media items');
const batchInput = z.strictObject({ assetIds: assetIds.min(2) });
const emptyInput = z.strictObject({});
const reviewSchema = z.strictObject({ ids: assetIds, names: z.array(z.string().min(1).max(4096)).min(1).max(maxItems) })
    .refine(review => review.ids.length === review.names.length, 'Every item needs a name');
type Review = z.infer<typeof reviewSchema>;
type MediaCall = { media: MediaLibrary; context: CallContext; signal?: AbortSignal };

export function mediaBatchDefinitions({ media }: { media?: MediaLibrary }): OmToolDefinition[] {
    if (!media) return [];
    const trash = { ...serviceDefinition({ name: 'om_media_trash_batch', schema: batchInput, policy: 'destructive',
        capability: 'Move several files to Trash together. Review 2–25 media assets or 2–25 filed documents. Use om_media_trash for one item',
        invoke: async () => localFailure({ code: 'forbidden', message: 'A reviewed media batch is required' }) }),
        search: { keywords: ['bulk remove', 'trash photos', 'delete several files'],
            queries: ['Move these pictures to Trash together.', 'Can you take all of these selected files out of my Library?'] } };
    const empty = { ...serviceDefinition({ name: 'om_media_empty_trash', schema: emptyInput, policy: 'destructive',
        capability: 'Empty the media Trash. One review covers up to 25 items. This cannot be undone',
        invoke: async () => localFailure({ code: 'forbidden', message: 'An exact Trash review is required' }) }),
        search: { keywords: ['empty trash', 'deleted files', 'permanent delete all'],
            queries: ['Empty all the deleted files from the library trash.', 'Can you permanently clear out the Library trash?'] } };
    return [{
        ...trash,
        prepareReview: input => prepareTrash({ ...input, media }),
        async invoke({ context, signal, reviewed }) {
            const review = parseBoundary({ schema: reviewSchema, input: reviewed?.arguments.trashBatch });
            if (!review.ok) return review;
            const { succeeded, failed } = await applyBatch({ review: review.value, run: ({ id: assetId }) => media.trash({ context, assetId }, { signal }) });
            return { ok: true, value: { moved: succeeded, failed } };
        },
    }, {
        ...empty,
        prepareReview: input => prepareEmpty({ ...input, media }),
        async invoke({ context, signal, reviewed }) {
            const review = parseBoundary({ schema: reviewSchema, input: reviewed?.arguments.emptyTrash });
            if (!review.ok) return review;
            const { succeeded, failed } = await applyBatch({ review: review.value, run: ({ id: assetId }) => media.purge({ context, assetId }, { signal }) });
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
    const page = await media.list({ context, query: { status: 'trashed', limit: maxItems + 1 } }, { signal });
    if (!page.ok) return page;
    if (!page.value.items.length) return localFailure<never>({ code: 'conflict', message: 'Trash is empty' });
    if (page.value.cursor || page.value.items.length > maxItems)
        return localFailure<never>({ code: 'limit_exceeded', message: 'Trash has too many items for one exact permanent deletion' });
    const review = batchReview({ assets: page.value.items });
    return review.ok ? { ok: true as const, value: { emptyTrash: review.value } } : review;
}

function batchReview({ assets }: { assets: readonly Asset[] }): Outcome<Review> {
    // Use the scoped record name and original filename from the single-item removal review.
    const review = { ids: assets.map(({ record }) => record.id),
        names: assets.map(({ record }) => record.title || record.originalFilename || 'Untitled media') };
    if (Buffer.byteLength(JSON.stringify(review)) > 32_000)
        return localFailure({ code: 'limit_exceeded', message: 'These names exceed the approval size limit. Choose fewer items.' });
    return parseBoundary({ schema: reviewSchema, input: review });
}

/** Dispatch only the IDs frozen in the approved review. Each item's receipt survives failures in other items. */
async function applyBatch({ review, run }: { review: Review; run(input: { id: string }): Promise<Outcome<unknown>> }) {
    const succeeded: string[] = [];
    const failed: { id: string; name: string; error: Pick<AppError, 'code' | 'message'> }[] = [];
    for (const [index, id] of review.ids.entries()) {
        const result = await run({ id }).catch(() => localFailure({ code: 'unavailable', message: 'Item outcome could not be verified' }));
        if (result.ok) succeeded.push(id);
        else failed.push({ id, name: review.names[index], error: { code: result.error.code, message: result.error.message.slice(0, 160) } });
    }
    return { succeeded, failed };
}
