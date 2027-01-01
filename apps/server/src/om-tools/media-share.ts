import { mediaShareInputSchema, mediaShareRevokeSchema, mediaShareStatusSchema, parseBoundary } from '@open-marketing/contracts';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { mediaShareReviewSchema, type createMediaSharing } from '@open-marketing/media-library';
import { serviceDefinition } from './service-definition.js';
import type { MediaShareHistory } from '../composition/media-share-jobs.js';
import { refusedBeforeJob, unsentRefusal } from './unsent-refusal.js';

/** Media sharing plus the job lookup that tells a refused link from one that may exist. */
export type MediaShareService = ReturnType<typeof createMediaSharing> & { history?: MediaShareHistory };

export function mediaShareDefinitions({ sharing }: { sharing?: MediaShareService }): OmToolDefinition[] {
    if (!sharing) return [];
    const create = serviceDefinition({ name: 'media_share', schema: mediaShareInputSchema, policy: 'write',
        capability: `Create a public viewing link for one saved media item.
Use when: You want anyone with the link to be able to view a specific library file.
Don't use when: You only need a link that already exists — use media_share_status instead.
Arguments: Use mediaId from the Media list. Pick a connected provider if needed and express supported expiry in days.
Returns: A link with url, provider and optional expiresAt. Share url with the intended viewers.
Side effects: After exact approval it uploads a copy to the provider and grants link access. It does not change the local file bytes.
Fails when: The provider or expiry is unsupported (invalid_input), sharing already exists (conflict), or the reviewed file or authority changed (forbidden)`,
        invoke: async () => localFailure({ code: 'forbidden', message: 'Exact share approval required' }) });
    return [{
        ...create, revision: '2', effects: ['publish'], exactApproval: true,
        async prepareReview({ context, input, signal }) {
            const parsed = parseBoundary({ schema: mediaShareInputSchema, input });
            if (!parsed.ok) return parsed;
            const share = await sharing.prepare({ context, ...parsed.value, signal });
            if (!share.ok) return share;
            const { filename, label, expiresAt } = share.value;
            const expiry = expiresAt === undefined ? '' : ' Link expires ' + new Date(expiresAt).toISOString().slice(0, 10) + ' UTC.';
            return { ok: true, value: { share: share.value,
                review: 'Anyone with this link can watch ' + filename + '. Share via ' + label + '?' + expiry } };
        },
        async invoke({ context, input, signal, reviewed }) {
            const parsed = mediaShareInputSchema.safeParse(input);
            const share = mediaShareReviewSchema.safeParse(reviewed?.arguments.share);
            if (!parsed.success || !share.success || !reviewed) return unsentRefusal({ result: localFailure({ code: 'forbidden', message: 'Exact share approval required' }) });
            const { operationId, argumentsDigest } = reviewed.envelope;
            const result = await sharing.create({ context, mediaId: parsed.data.mediaId, review: share.data, operationId,
                reviewedDigest: argumentsDigest, signal });
            if (result.ok || !sharing.history) return result;
            return refusedBeforeJob({ result, history: sharing.history }, { context, operationId });
        },
    }, serviceDefinition({ name: 'media_share_status', schema: mediaShareInputSchema.pick({ mediaId: true }), policy: 'read',
        capability: `List public links and available sharing providers for a saved file.
Use when: You want to copy an existing link, see whether it expires or check what providers can share the file.
Don't use when: You want to stop a public link working — use media_share_revoke instead.
Arguments: Use the exact library item ID as mediaId.
Returns: providers and shares lists. Use a share's provider for revocation or url to copy the current link.
Side effects: None; read-only.
Fails when: The media identifier fails validation (invalid_input) or sharing status cannot be read (unavailable)`, outputSchema: mediaShareStatusSchema,
        invoke: ({ context, value, signal }) => sharing.status({ context, ...value, signal }) }),
    { ...serviceDefinition({ name: 'media_share_revoke', schema: mediaShareRevokeSchema, policy: 'write', sideEffects: 'external-stop', ownerOnly: true,
        capability: `Revoke a saved file's public link for one sharing provider.
Use when: You are the owner and want anyone with the public URL to lose access.
Don't use when: You still need to identify its provider — use media_share_status instead.
Arguments: Use mediaId and the provider ID from the saved share status.
Returns: An object with revoked set to true. Use media_share_status to confirm which links remain.
Side effects: Removes the public access and its recorded link. It does not delete the media file.
Fails when: A scoped owner or catalog operation is required (forbidden), or the provider is unavailable (unavailable)`,
        outputSchema: z.strictObject({ revoked: z.literal(true) }), invoke: ({ context, value, operationId, signal }) => operationId
            ? sharing.revoke({ context, ...value, operationId, signal })
            : Promise.resolve(localFailure({ code: 'forbidden', message: 'Stop sharing requires a catalog operation' })) }), exactApproval: true, ownerAssistantWrite: true }];
}
