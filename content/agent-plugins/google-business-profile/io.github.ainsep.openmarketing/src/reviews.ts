import { z } from "zod";
import {
  callContextSchema, definePluginTools, pluginConfigurationSchema, publicReviewReplyCapability, publicReviewReplyInputSchema, publicReviewSchema,
  type CallOptions, type Outcome, type PluginCapabilityDependencies, type PluginToolInvocation, type PluginToolsFactory,
} from "@open-marketing/contracts";
import { credentialSchema } from "./schemas.ts";
import { failure, readBody, responseFailure } from "./transport.ts";

const parentSchema = z.string().regex(/^accounts\/[0-9]{1,30}\/locations\/[0-9]{1,30}$/);
const reviewIdSchema = z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.=-]{0,195}$/);
const cursor = z.string().min(1).max(2048);
const pageLimit = 20;
const listInput = z.strictObject({
  limit: z.int().min(1).max(pageLimit).default(10).describe("Maximum number of reviews in this page."),
  cursor: cursor.optional().describe("Cursor from the previous page for this location."),
}).describe("Which page of reviews to read.");
const replyInput = publicReviewReplyInputSchema.extend({
  review: publicReviewSchema.extend({ id: reviewIdSchema.describe("Review ID from the list.") })
    .describe("Copy the entire review, including the existing reply."),
}).describe("The review to answer and the exact reply text.");
const list = "list_reviews";
const reply = "reply_to_review";

export const { tools, parseTool } = definePluginTools({ tools: [
  { name: list, effects: ["read"], capabilityId: "inbox.list.v1", inputSchema: listInput, description: `Read reviews for one connected location.
Use when: You need recent reviews, star ratings or existing replies.
Don't use when: You have a review and want to answer it — use reply_to_review.
Arguments: Select the connected account and location. Pass the returned cursor unchanged for another page.
Returns: A page of reviews and the account and location to use when replying.
Side effects: None; read-only.
Fails when: The account or location cannot be used, or the review API is unavailable.` },
  { name: reply, effects: ["post"], capabilityId: publicReviewReplyCapability, inputSchema: replyInput, description: `Reply publicly to one review after exact approval.
Use when: The user wants to answer a review in a connected location.
Don't use when: You only need to read reviews — use list_reviews.
Arguments: Copy the target and entire review from the list. Give the exact reply text.
Returns: Whether the reply was read back as published, pending, rejected or unverified.
Side effects: Creates or replaces one public reply after approval.
Fails when: The review is gone or changed, the reply is refused, or the account cannot be used.` },
] });

const stamp = z.iso.datetime({ offset: true }).transform(value => Date.parse(value));
const wireReview = z.object({
  name: z.string().max(256), reviewer: z.object({ displayName: z.string().max(256).optional() }).optional(),
  starRating: z.int().min(1).max(5), comment: z.string().max(4096).optional(),
  createTime: stamp, updateTime: stamp,
  reviewReply: z.object({ comment: z.string().max(4096), updateTime: stamp, reviewReplyState: z.string().max(50).optional() }).optional(),
});
const wirePage = z.object({ reviews: z.array(wireReview).max(pageLimit).default([]), nextPageToken: cursor.optional() });
type Review = z.infer<typeof publicReviewSchema>;
type ReviewTarget = z.infer<typeof publicReviewReplyInputSchema>["target"];
type Session = { target: ReviewTarget; fetch: typeof fetch; token: string; signal: AbortSignal };

const accessError = "Google must approve your project for Business Profile reviews. Check your project and location access.";
const unknown = { status: "unknown" as const, message: "The reply could not be verified. Read the review before trying again." };
const replyStates = new Map<string, NonNullable<Review["reply"]>["status"]>([
  ["APPROVED", "published"], ["PENDING", "pending"], ["REJECTED", "rejected"],
]);

function capabilityTarget({ dependencies, call }: { dependencies: PluginCapabilityDependencies; call: PluginToolInvocation }): Outcome<ReviewTarget> {
  const config = pluginConfigurationSchema.extend({ accountId: parentSchema }).safeParse(dependencies.configuration);
  const context = callContextSchema.safeParse(call.context);
  if (!config.success || !context.success) return failure({ code: "forbidden", message: "Select a connected account and location." });
  const { scope, accountId, connectionId } = config.data;
  if (scope.ownerId !== context.data.scope.ownerId || scope.workspaceId !== context.data.scope.workspaceId
    || call.connection.accountId !== accountId || call.connection.connectionId !== connectionId) {
    return failure({ code: "forbidden", message: "The review location is outside this connection." });
  }
  const [, account, , location] = accountId.split("/");
  return { ok: true, value: { account: "accounts/" + account, location: "locations/" + location } };
}

async function openReviewSession({ dependencies, call, target }: {
  dependencies: PluginCapabilityDependencies; call: PluginToolInvocation; target: ReviewTarget;
}, options: CallOptions): Promise<Outcome<Session>> {
  const signal = options.signal ?? new AbortController().signal;
  const access = await dependencies.credentials.access({ connectionId: call.connection.connectionId, accountId: target.account + "/" + target.location }, { signal });
  if (!access.ok) return failure({ code: access.error.code, message: "Reconnect the Business Profile account." });
  const token = credentialSchema.shape.accessToken.safeParse(access.value.accessToken);
  if (!token.success) return failure({ code: "unauthenticated", message: "Reconnect the Business Profile account." });
  return { ok: true, value: { target, token: token.data, fetch: dependencies.fetch, signal } };
}

export const createTools: PluginToolsFactory = dependencies => ({
  async invoke(call, options = {}) {
    const parsed = parseTool({ name: call.name, input: call.input });
    if (!parsed.ok) return parsed;
    const target = capabilityTarget({ dependencies, call });
    if (!target.ok) return target;
    try {
      const session = await openReviewSession({ dependencies, call, target: target.value }, options);
      if (!session.ok) return session;
      return await invokeReview({ name: call.name, input: parsed.value, session: session.value });
    } catch {
      return failure({ code: options.signal?.aborted ? "cancelled" : "unavailable", message: "Could not read reviews. Check the connection." });
    }
  },
});

function invokeReview({ name, input, session }: { name: string; input: unknown; session: Session }): Promise<Outcome<unknown>> {
  return name === list ? listReviews({ ...session, input: listInput.parse(input) }) : replyToReview({ ...session, input: replyInput.parse(input) });
}

function reviewsUrl({ target }: Pick<Session, "target">): URL {
  return new URL("https://businessprofilereviews.googleapis.com/v1alpha/" + target.location + "/reviews");
}

function readbackUrl({ target, id }: Pick<Session, "target"> & { id: string }): URL {
  return new URL(reviewsUrl({ target }).href + "/" + encodeURIComponent(id));
}

async function request({ url, fetch, token, signal, text }: Session & { url: URL; text?: string }): Promise<Response> {
  signal.throwIfAborted();
  const headers = { Authorization: "Bearer " + token, Accept: "application/json" };
  return text === undefined ? fetch(url, { signal, redirect: "error", headers }) :
    fetch(url, { method: "PATCH", signal, redirect: "error", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ comment: text }) });
}

function reviewFailure({ response, url }: { response: Response; url: URL }): Outcome<never> | undefined {
  const rejected = responseFailure({ response, url });
  if (!rejected) return;
  void response.body?.cancel().catch(() => {}); // The rejected status is already the reported cause.
  if (response.status === 403) return failure({ code: "forbidden", message: accessError });
  return rejected;
}

async function json({ session, url, checkMissing }: { session: Session; url: URL; checkMissing?: true }): Promise<Outcome<unknown>> {
  const response = await request({ ...session, url });
  const rejected = reviewFailure({ response, url });
  if (rejected) return checkMissing && response.status === 404 ? changedReview() : rejected;
  return readBody({ response, signal: session.signal });
}

function normalizeReview({ value, target }: { value: z.infer<typeof wireReview>; target: ReviewTarget }): Review | undefined {
  const id = reviewIdSchema.safeParse(value.name.slice(target.location.length + "/reviews/".length));
  if (!value.name.startsWith(target.location + "/reviews/") || !id.success) return;
  const reply = value.reviewReply;
  return { id: id.data, reviewer: value.reviewer?.displayName ?? null, rating: value.starRating,
    text: value.comment ?? "", createdAt: value.createTime, updatedAt: value.updateTime, reply: reply ? {
      text: reply.comment, updatedAt: reply.updateTime, status: replyStates.get(reply.reviewReplyState ?? "") ?? "unknown",
    } : null };
}

async function listReviews({ input, ...session }: Session & { input: z.infer<typeof listInput> }): Promise<Outcome<unknown>> {
  const url = reviewsUrl(session);
  url.searchParams.set("pageSize", String(input.limit));
  if (input.cursor) url.searchParams.set("pageToken", input.cursor);
  const result = await json({ session, url });
  if (!result.ok) return result;
  const page = wirePage.safeParse(result.value);
  if (!page.success || page.data.reviews.length > input.limit) return invalidReview();
  const items = page.data.reviews.map(value => normalizeReview({ value, target: session.target }));
  if (items.some(item => item === undefined)) return invalidReview();
  return { ok: true, value: { target: session.target, items, cursor: page.data.nextPageToken ?? null } };
}

function invalidReview(): Outcome<never> {
  return failure({ code: "protocol_mismatch", message: "The review response could not be read." });
}

function changedReview(): Outcome<never> {
  return failure({ code: "conflict", message: "The review is gone or changed. Read it again before replying." });
}

async function getReview({ session, url }: { session: Session; url: URL }): Promise<Outcome<Review>> {
  const result = await json({ session, url, checkMissing: true });
  if (!result.ok) return result;
  const checked = wireReview.safeParse(result.value);
  const review = checked.success && normalizeReview({ value: checked.data, target: session.target });
  return review ? { ok: true, value: review } : invalidReview();
}

async function replyToReview({ input, ...session }: Session & { input: z.infer<typeof replyInput> }): Promise<Outcome<unknown>> {
  if (session.target.account !== input.target.account || session.target.location !== input.target.location)
    return failure({ code: "forbidden", message: "The review location is outside this connection." });
  const url = readbackUrl({ target: session.target, id: input.review.id });
  const before = await getReview({ session, url });
  if (!before.ok) return before;
  if (JSON.stringify(before.value) !== JSON.stringify(input.review)) return changedReview();
  if (before.value.reply?.text === input.text) return { ok: true, value: { status: before.value.reply.status, review: before.value } };
  const sent = await sendOnce({ session, url: new URL(url.href + "/reply"), text: input.text });
  if (!sent.ok) return sent;
  return verifyReply({ session, url, id: input.review.id, text: input.text });
}

/** All ambiguous responses go through the same readback. The outbox still owns the single attempt. */
async function sendOnce({ session, url, text }: { session: Session; url: URL; text: string }): Promise<Outcome<void>> {
  try {
    url.searchParams.set("updateMask", "comment");
    const response = await request({ ...session, url, text });
    if (response.ok || response.status >= 500) {
      void response.body?.cancel().catch(() => {}); // The review readback is the result evidence.
      return { ok: true, value: undefined };
    }
    if (response.status === 404) {
      void response.body?.cancel().catch(() => { /* The rejected status already determines the reply outcome. */ });
      return changedReview();
    }
    return reviewFailure({ response, url }) ?? invalidReview();
  } catch { /* Only readback can confirm an ambiguous reply without repeating the write. */ return { ok: true, value: undefined }; }
}

async function verifyReply({ session, url, id, text }: { session: Session; url: URL; id: string; text: string }): Promise<Outcome<unknown>> {
  try {
    const actual = await getReview({ session, url });
    if (actual.ok && actual.value.id === id && actual.value.reply?.text === text) {
      return { ok: true, value: { status: actual.value.reply.status, review: actual.value } };
    }
  } catch { /* Readback failed after the only send. */ }
  return { ok: true, value: unknown };
}
