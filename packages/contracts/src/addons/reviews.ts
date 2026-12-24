import { z } from "zod";
import { epochSchema, idSchema } from "../values/index.js";

export const publicReviewReplyCapability = "inbox.reply.v1";
export const reviewLocationSchema = z.strictObject({
  account: idSchema.describe("Account from the review list."), location: idSchema.describe("Location from the review list."),
});
export const reviewReplyStatusSchema = z.enum(["published", "pending", "rejected", "unknown"]);
export const publicReviewSchema = z.strictObject({
  id: idSchema.describe("Review ID from the list."),
  reviewer: z.string().max(256).nullable().describe("Reviewer's public name, or null when none is shown."),
  rating: z.int().min(1).max(5).describe("Star rating from 1 to 5."),
  text: z.string().max(4096).describe("Review text, empty for a rating without words."),
  createdAt: epochSchema.describe("When the review was written, in epoch milliseconds."),
  updatedAt: epochSchema.describe("When the review last changed, in epoch milliseconds."),
  reply: z.strictObject({
    text: z.string().max(4096).describe("Text of the existing public reply."),
    updatedAt: epochSchema.describe("When the reply last changed, in epoch milliseconds."),
    status: reviewReplyStatusSchema.describe("Publication state of the existing reply."),
  }).nullable().describe("Existing public reply, or null when there is none."),
});
export const publicReviewReplyInputSchema = z.strictObject({
  target: reviewLocationSchema.describe("Copy the account and location from the review list."),
  review: publicReviewSchema.describe("Copy the entire review, including the existing reply."),
  text: z.string().trim().min(1).max(2048).describe("The exact public reply text."),
});
