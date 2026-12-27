import { createHash } from 'node:crypto';
import { capabilityCatalog, digestSchema, epochSchema, idSchema, pageQuerySchema, validTimezone } from '@open-marketing/contracts';
import { z } from 'zod';

export const organicCapability = 'organic.publish.v1';
export const organicReviewHandler = 'organic.review';
export const organicReviewOperationPrefix = 'organic-review:';
const timeZone = z.string().min(1).max(100).refine(value => !/^[+-]/.test(value) && validTimezone({ value }),
    'Use an IANA time zone such as America/Los_Angeles.').describe('IANA time zone used for the specified date and time.');
export const reviewTime = { scheduledAt: epochSchema.max(8_640_000_000_000_000).describe('Scheduled instant in Unix epoch milliseconds.'), timeZone };
const publisher = z.strictObject({
    tool: idSchema.describe('Registered publishing tool or image review destination.'), connectionId: idSchema.describe('Saved connection ID for the destination.'), accountId: idSchema.describe('Account ID for the selected social destination.'), arguments: capabilityCatalog[organicCapability].input.describe('Exact content and language to review.'),
});
const revision = epochSchema.min(1).max(Number.MAX_SAFE_INTEGER - 1).describe('Current revision from the schedule list.');
export const scheduleInput = z.strictObject({ publisher: publisher.describe('Target account, action and exact post content.'), ...reviewTime, imageAssetId: idSchema.optional().describe('Optional Media asset ID for a still-image review.'),
    draftId: idSchema.optional().describe('Saved post draft this schedule comes from.') });
export const imageSnapshot = z.strictObject({ assetId: idSchema.describe('Media library image ID.'), title: z.string().min(1).max(256).describe('Saved image title displayed in the review.'), sha256: digestSchema.describe('Digest of the exact saved image.') });
export const scheduleKey = z.strictObject({ scheduleId: idSchema.describe('Saved schedule ID from the social post list.'), revision });
export const rescheduleInput = scheduleKey.extend(reviewTime);
export const listScheduleInput = pageQuerySchema.partial();
export const scheduleData = scheduleInput.extend({ publisherRevision: idSchema, image: imageSnapshot.optional(), destination: z.string().max(200).optional(),
    approval: digestSchema.optional() });
export const scheduleState = z.enum(['scheduled', 'cancelled', 'awaiting_approval', 'review_unavailable']);
export type ScheduleInput = z.infer<typeof scheduleInput>;
export type RescheduleInput = z.infer<typeof rescheduleInput>;
export type ScheduleData = z.infer<typeof scheduleData>;
export type ScheduleKey = z.infer<typeof scheduleKey>;
export type ScheduleState = z.infer<typeof scheduleState>;

export function reviewJob({ key }: { key: ScheduleKey }) {
    const digest = createHash('sha256').update(JSON.stringify([key.scheduleId, key.revision])).digest('hex');
    const operationId = organicReviewOperationPrefix + digest;
    return { handler: organicReviewHandler, operationId, idempotencyKey: operationId, argumentsDigest: digest, payload: key };
}
