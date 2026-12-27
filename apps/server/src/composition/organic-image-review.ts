import { createHash } from 'node:crypto';
import { z } from 'zod';
import { chatImageMaxBytes, digestSchema, idSchema, type CallContext, type CallOptions, type Outcome } from '@open-marketing/contracts';
import type { MediaLibrary } from '@open-marketing/media-library';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition } from '../om-tools/service-definition.js';
import { localFailure } from './local-auth.js';
import { imageSnapshot, postTextFact, reviewTime } from './organic-schedule-types.js';

export const imageReviewName = 'om_posts_image_review';
export const imageDestinationName = 'om_posts_image_destination_get';
const target = z.strictObject({ tool: idSchema.describe('Image review tool identifier from the destination result.'), connectionId: idSchema.describe('Saved connection ID of the review destination.'), accountId: idSchema.describe('Exact account ID of the review destination.') });
const destination = target.extend({ label: z.string().min(1).max(200).describe('Display label of the destination.'), revision: idSchema.describe('Destination revision returned during image lookup.') });
const snapshot = destination.extend({ image: imageSnapshot.describe('Image evidence returned by the image snapshot.'), text: z.string().min(1).max(1500).describe('Exact caption to include in the review.'), ...reviewTime });
type Target = z.infer<typeof target>;
type Scope = { context: CallContext };
export type OrganicImageDestination = (input: Scope) => Promise<Outcome<z.infer<typeof destination> | null>>;
type Deps = { organicImageDestination?: OrganicImageDestination; media?: Pick<MediaLibrary, 'readImage'> };

function unavailable() {
    return localFailure<never>({ code: 'forbidden', message: 'No supported image review destination for this account. Nothing was scheduled or published.' });
}

async function readDestination(input: Scope & { deps: Deps }) {
    const result = await input.deps.organicImageDestination?.(input);
    if (!result || !result.ok) return result ?? { ok: true as const, value: null };
    const parsed = destination.nullable().safeParse(result.value);
    return parsed.success ? { ok: true as const, value: parsed.data } : unavailable();
}

async function readSnapshot(input: Scope & { deps: Deps; target: Target; assetId: string }) {
    const result = await readDestination(input);
    if (!result.ok) return result;
    const row = result.value;
    if (!row || row.tool !== input.target.tool || row.connectionId !== input.target.connectionId || row.accountId !== input.target.accountId) return unavailable();
    const media = await input.deps.media?.readImage({ context: input.context, assetId: input.assetId, maxBytes: chatImageMaxBytes });
    if (!media?.ok) return media ?? unavailable();
    const { record, blob } = media.value.asset;
    const image = imageSnapshot.safeParse({ assetId: record.id, title: record.title || record.originalFilename, sha256: digestSchema.parse(blob.sha256) });
    return image.success ? { ok: true as const, value: { ...row, image: image.data } } : unavailable();
}

/** Resolve exactly one active image in the authenticated workspace. Recheck the bytes at dispatch. */
export async function readPublicationImage(input: Scope & { media?: Deps['media']; assetId: string }, options?: CallOptions) {
    const result = await input.media?.readImage({ context: input.context, assetId: input.assetId, maxBytes: chatImageMaxBytes }, options);
    if (!result?.ok) return result ?? localFailure<never>({ message: 'Image library unavailable.' });
    const { asset: { record, blob }, bytes } = result.value;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    // A stale or corrupted blob cannot substitute for the image selected for publication.
    if (sha256 !== blob.sha256) return localFailure<never>({ code: 'conflict', message: 'The saved image could not be verified.' });
    const contentType = record.source.contentType;
    const image = imageSnapshot.safeParse({ assetId: record.id, title: record.title || record.originalFilename, sha256 });
    return image.success && contentType?.startsWith('image/') ? { ok: true as const, value: { image: image.data, bytes, contentType } }
        : localFailure<never>({ code: 'invalid_input', message: 'Choose a valid saved image.' });
}

type ApprovedImage = Scope & { media?: Deps['media']; assetId: string; sha256: string };

/** The saved image, only while its bytes are still the ones named. A replaced image cannot inherit an approval. */
export async function readApprovedImage(input: ApprovedImage, options?: CallOptions) {
    const media = await readPublicationImage(input, options);
    if (!media.ok || media.value.image.sha256 === input.sha256) return media;
    return localFailure<never>({ code: 'conflict', message: 'The approved image changed. Review a fresh post.' });
}

/** The card for publishing one exact picture now: the picture, its whole caption and the account. */
export async function publicationReview(input: ApprovedImage & { caption: string; account: string }) {
    const media = await readApprovedImage(input);
    if (!media.ok) return media;
    const { assetId, sha256, caption } = input;
    return { ok: true as const, value: { reviewTitle: 'Publish this picture post?', picture: { assetId, sha256, caption }, reviewFacts: [
        postTextFact({ text: caption }), { label: 'Account', value: input.account.slice(0, 2048) }, { label: 'Media', value: media.value.image.title },
    ] } };
}

const requestedImage = z.strictObject({ target: target.describe('Exact destination returned by image destination discovery.'), assetId: idSchema.describe('Media library asset ID of the still image.') });
/** These tools resolve a single host-admitted destination without publishing credentials.
 * Marking a preview reviewed needs no card. A due scheduled review is still shown to the owner
 * as a card, which only acknowledges the preview and cannot invoke a publisher. */
export function organicImageDefinitions(deps: Deps): OmToolDefinition[] {
    return [
        { ...serviceDefinition({ name: imageDestinationName, schema: z.strictObject({}), policy: 'read',
            capability: `Find the workspace's supported destination for reviewing a still-image post.
Use when: You need a supported target before inspecting or scheduling an image review.
Don't use when: You already know the destination and need the specific photo's evidence — use om_posts_image_snapshot instead.
Arguments: Destination selection uses the connected accounts in this workspace.
Returns: The destination with tool, accountId, connectionId and revision, or null if none is available.
Side effects: None; read-only.
Fails when: The configured image review destination fails validation (forbidden)`,
            invoke: input => readDestination({ ...input, deps }) }),
            search: { keywords: ['photo post review', 'image destination', 'where preview image'],
                queries: ['Where can I review this photo post?', 'Which destination supports image review?'] } },
        { ...serviceDefinition({ name: 'om_posts_image_snapshot', schema: requestedImage, policy: 'read',
            capability: `Read a saved photo's details for a specific social post review target.
Use when: You want to confirm which still image and destination will appear in the local review.
Don't use when: You have the snapshot and want exact review of the caption and image — use om_posts_image_review instead.
Arguments: Use the target from om_posts_image_destination_get and the assetId from the Media library.
Returns: The destination plus image with assetId, title and sha256. Use image in the exact post review.
Side effects: None; read-only.
Fails when: The target changed or does not support image review (forbidden), or the asset cannot be read`,
            invoke: input => readSnapshot({ ...input, ...input.value, deps }) }),
            search: { keywords: ['check photo', 'still image', 'review destination'],
                queries: ['Can you check whether this image is ready for review?', 'Does this photo match the intended review destination?'] } },
        { ...serviceDefinition({ name: imageReviewName, schema: snapshot, policy: 'write', ownerOnly: true,
            capability: `Review the exact photo and caption for a social post.
Use when: You want to mark a still-image post preview as reviewed without publishing it.
Don't use when: You want to choose a different time for an existing queued review — use om_posts_reschedule instead.
Arguments: Use the destination and image metadata from om_posts_image_snapshot. Supply the exact caption and scheduled review time.
Returns: An object with status reviewed.
Side effects: Records review of the preview. It never publishes the image or the caption.
Fails when: The image, destination or review time fails input validation (invalid_input)`,
            invoke: async () => ({ ok: true, value: { status: 'reviewed' } }) }),
            search: { keywords: ['review photo caption', 'image approval', 'check still-image post'],
                queries: ['Can I review this photo and caption together?', 'Show me exactly what the image post review contains.'] },
            review: 'Image review only. No post will be published, even if you mark it reviewed.' },
    ];
}
