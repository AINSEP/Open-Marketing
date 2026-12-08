import { createHash } from 'node:crypto';
import { capabilityCatalog, digestSchema, epochSchema, idSchema, pageQuerySchema, validTimezone } from '@open-marketing/contracts';
import { z } from 'zod';

export const organicCapability = 'organic.publish.v1';
export const organicReviewHandler = 'organic.review';
const timeZone = z.string().min(1).max(100).refine(value => !/^[+-]/.test(value) && validTimezone({ value }),
    'Use an IANA time zone such as America/Los_Angeles.');
export const reviewTime = { scheduledAt: epochSchema.max(8_640_000_000_000_000), timeZone };
const publisher = z.strictObject({
    tool: idSchema, connectionId: idSchema, accountId: idSchema, arguments: capabilityCatalog[organicCapability].input,
});
const revision = epochSchema.min(1).max(Number.MAX_SAFE_INTEGER - 1);
export const scheduleInput = z.strictObject({ publisher, ...reviewTime, imageAssetId: idSchema.optional() });
export const imageSnapshot = z.strictObject({ assetId: idSchema, title: z.string().min(1).max(256), sha256: digestSchema });
export const scheduleKey = z.strictObject({ scheduleId: idSchema, revision });
export const rescheduleInput = scheduleKey.extend(reviewTime);
export const listScheduleInput = pageQuerySchema.partial();
export const scheduleData = scheduleInput.extend({ publisherRevision: idSchema, image: imageSnapshot.optional(), destination: z.string().max(200).optional() });
export const scheduleState = z.enum(['scheduled', 'cancelled', 'awaiting_approval', 'review_unavailable']);
export type ScheduleInput = z.infer<typeof scheduleInput>;
export type RescheduleInput = z.infer<typeof rescheduleInput>;
export type ScheduleData = z.infer<typeof scheduleData>;
export type ScheduleKey = z.infer<typeof scheduleKey>;
export type ScheduleState = z.infer<typeof scheduleState>;

export function reviewJob({ key }: { key: ScheduleKey }) {
    const digest = createHash('sha256').update(JSON.stringify([key.scheduleId, key.revision])).digest('hex');
    const operationId = 'organic-review:' + digest;
    return { handler: organicReviewHandler, operationId, idempotencyKey: operationId, argumentsDigest: digest, payload: key };
}
