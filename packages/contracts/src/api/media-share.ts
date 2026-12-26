import { z } from 'zod';
import { idSchema, epochSchema } from '../values/index.js';

export const mediaShareExpirySchema = z.union([z.literal(7), z.literal(30), z.literal(90)]);
export const mediaShareInputSchema = z.strictObject({ mediaId: idSchema.describe("Media ID from the library."), provider: idSchema.optional().describe("Connected sharing provider ID to use."), expiry: mediaShareExpirySchema.optional().describe("Optional lifetime of the public link in days.") });
export const mediaShareUrlSchema = z.url().max(2048).refine(value => {
    const url = URL.parse(value);
    return url?.protocol === 'https:' && !url.username && !url.password;
});
export const mediaShareLinkSchema = z.strictObject({ provider: idSchema, url: mediaShareUrlSchema, expiresAt: epochSchema.optional() });
export const mediaShareRecordSchema = mediaShareLinkSchema.partial({ url: true }).extend({ createdAt: epochSchema });
export const mediaShareStatusSchema = z.strictObject({
    providers: z.array(z.strictObject({ id: idSchema, label: z.string().min(1).max(100), expiry: z.boolean(), connected: z.boolean() })).max(10),
    shares: z.array(mediaShareRecordSchema).max(10),
});
export const mediaShareRevokeSchema = z.strictObject({ mediaId: idSchema.describe("Media ID whose share will be revoked."), provider: idSchema.describe("Provider ID from the existing share record.") });
