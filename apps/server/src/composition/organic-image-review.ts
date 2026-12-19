import { z } from 'zod';
import { chatImageMaxBytes, digestSchema, idSchema, type CallContext, type Outcome } from '@open-marketing/contracts';
import type { MediaLibrary } from '@open-marketing/media-library';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition } from '../om-tools/service-definition.js';
import { localFailure } from './local-auth.js';
import { imageSnapshot, reviewTime } from './organic-schedule-types.js';

export const imageReviewName = 'om_posts_image_review';
export const imageDestinationName = 'om_posts_image_destination_get';
const target = z.strictObject({ tool: idSchema, connectionId: idSchema, accountId: idSchema });
const destination = target.extend({ label: z.string().min(1).max(200), revision: idSchema });
const snapshot = destination.extend({ image: imageSnapshot, text: z.string().min(1).max(1500), ...reviewTime });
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

const requestedImage = z.strictObject({ target, assetId: idSchema });
/** These tools resolve a single host-admitted destination without publishing credentials.
 * The exact owner card only acknowledges a local preview and cannot invoke a publisher. */
export function organicImageDefinitions(deps: Deps): OmToolDefinition[] {
    return [
        { ...serviceDefinition({ name: imageDestinationName, schema: z.strictObject({}), policy: 'read',
            capability: 'Find the supported organic image review destination, or null. This destination supports review only, not publishing',
            invoke: input => readDestination({ ...input, deps }) }),
            search: { keywords: ['photo post review', 'where preview image'],
                queries: ['Where can I review this photo post?', 'Which destination supports image review?'] } },
        { ...serviceDefinition({ name: 'om_posts_image_snapshot', schema: requestedImage, policy: 'read',
            capability: 'Check that a photo matches the requested review destination. Review only',
            invoke: input => readSnapshot({ ...input, ...input.value, deps }) }),
            search: { keywords: ['check photo', 'still image', 'review destination'],
                queries: ['Can you check whether this image is ready for review?', 'Does this photo match the intended review destination?'] } },
        { ...serviceDefinition({ name: imageReviewName, schema: snapshot, policy: 'write', ownerOnly: true,
            capability: 'Review the exact photo and caption. This fixture review does not publish',
            invoke: async () => ({ ok: true, value: { status: 'reviewed' } }) }),
            search: { keywords: ['review photo caption', 'image approval'],
                queries: ['Can I review this photo and caption together?', 'Show me exactly what the image post review contains.'] },
            exactApproval: true, review: 'Image review only. No post will be published, even if you mark it reviewed.' },
    ];
}
