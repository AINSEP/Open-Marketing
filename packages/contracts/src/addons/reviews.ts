import { z } from "zod";
import { epochSchema, idSchema } from "../values/index.js";

export const publicReviewReplyCapability = "inbox.reply.v1";
export const reviewLocationSchema = z.strictObject({ account: idSchema, location: idSchema });
export const reviewReplyStatusSchema = z.enum(["published", "pending", "rejected", "unknown"]);
export const publicReviewSchema = z.strictObject({
  id: idSchema, reviewer: z.string().max(256).nullable(), rating: z.int().min(1).max(5),
  text: z.string().max(4096), createdAt: epochSchema, updatedAt: epochSchema,
  reply: z.strictObject({ text: z.string().max(4096), updatedAt: epochSchema, status: reviewReplyStatusSchema }).nullable(),
});
export const publicReviewReplyInputSchema = z.strictObject({
  target: reviewLocationSchema.describe("Copy the account and location from the review list."),
  review: publicReviewSchema.describe("Copy the entire review, including the existing reply."),
  text: z.string().trim().min(1).max(2048).describe("The exact public reply text."),
});
