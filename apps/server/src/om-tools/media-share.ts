import { mediaShareInputSchema, mediaShareRevokeSchema, mediaShareStatusSchema, parseBoundary } from '@open-marketing/contracts';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { mediaShareReviewSchema, type createMediaSharing } from '@open-marketing/media-library';
import { serviceDefinition } from './service-definition.js';

export function mediaShareDefinitions({ sharing }: { sharing?: ReturnType<typeof createMediaSharing> }): OmToolDefinition[] {
    if (!sharing) return [];
    const create = serviceDefinition({ name: 'media_share', schema: mediaShareInputSchema, policy: 'write',
        capability: 'Create a public view link for a media item. Uses a connected provider unless one is specified. Expiry is in days',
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
        invoke({ context, input, signal, reviewed }) {
            const parsed = mediaShareInputSchema.safeParse(input);
            const share = mediaShareReviewSchema.safeParse(reviewed?.arguments.share);
            if (!parsed.success || !share.success || !reviewed) return Promise.resolve(localFailure({ code: 'forbidden', message: 'Exact share approval required' }));
            return sharing.create({ context, mediaId: parsed.data.mediaId, review: share.data, operationId: reviewed.envelope.operationId,
                reviewedDigest: reviewed.envelope.argumentsDigest, signal });
        },
    }, serviceDefinition({ name: 'media_share_status', schema: mediaShareInputSchema.pick({ mediaId: true }), policy: 'read',
        capability: 'Find connected sharing providers and links recorded on a media item', outputSchema: mediaShareStatusSchema,
        invoke: ({ context, value, signal }) => sharing.status({ context, ...value, signal }) }),
    serviceDefinition({ name: 'media_share_revoke', schema: mediaShareRevokeSchema, policy: 'destructive', sideEffects: 'external-stop',
        capability: 'Remove the public access permission for a media file and provider without deleting the file',
        outputSchema: z.strictObject({ revoked: z.literal(true) }), invoke: ({ context, value, operationId, signal }) => operationId
            ? sharing.revoke({ context, ...value, operationId, signal })
            : Promise.resolve(localFailure({ code: 'forbidden', message: 'Stop sharing requires a catalog operation' })) })];
}
