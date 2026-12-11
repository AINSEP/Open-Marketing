import { z } from 'zod';
import { epochSchema, idSchema } from '../values/index.js';

const kind = z.enum(['comment', 'message', 'review']);
const pageToken = z.string().min(1).max(2048);

export const inboxListInput = z.strictObject({
  kinds: z.array(kind).min(1).max(3).refine(kinds => new Set(kinds).size === kinds.length),
  unrepliedOnly: z.boolean().optional(), postRef: idSchema.optional(),
  pageToken: pageToken.optional(), limit: z.int().min(1).max(50).optional(),
});
export const inboxListOutput = z.strictObject({
  items: z.array(z.strictObject({
    itemId: idSchema, kind, authorName: z.string().max(200), text: z.string().max(4000),
    receivedAt: epochSchema, rating: z.int().min(1).max(5).optional(), postRef: idSchema.optional(),
    postExcerpt: z.string().max(200).optional(), replied: z.boolean(),
    permalink: z.url({ protocol: /^https$/ }).max(2048).optional(),
    visibility: z.enum(['public', 'private']),
  })).max(50),
  nextPageToken: pageToken.optional(),
});
export const inboxReplyInput = z.strictObject({ operationId: idSchema, itemId: idSchema, text: z.string().min(1).max(4000) });
export const inboxReplyOutput = z.strictObject({ itemId: idSchema, replyRef: idSchema, repliedAt: epochSchema });
