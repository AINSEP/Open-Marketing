import { callContextSchema } from "@open-marketing/contracts";
import { expect, it } from "vitest";
import { createTools } from "../src/index.ts";
import { fixture, context } from "./fixtures.ts";

const wire = {
  name: "locations/2/reviews/review-one", reviewer: { displayName: "A reviewer" }, starRating: 4,
  comment: "Helpful service", createTime: "2026-12-01T10:00:00Z", updateTime: "2026-12-02T12:00:00Z",
  reviewReply: { comment: "Thanks", updateTime: "2026-12-03T10:00:00Z", reviewReplyState: "APPROVED" },
};
const review = {
  id: "review-one", reviewer: "A reviewer", rating: 4, text: "Helpful service",
  createdAt: Date.parse(wire.createTime), updatedAt: Date.parse(wire.updateTime),
  reply: { text: "Thanks", updatedAt: Date.parse(wire.reviewReply.updateTime), status: "published" },
};
const call = { context: callContextSchema.parse(context), connection: { connectionId: "connection", accountId: "accounts/1/locations/2" },
  operationId: "review-operation", moneyExposure: null, requiredLimit: null };

it("lists a bounded page of normalized reviews for the bound location", async () => {
  const f = fixture({ fetch: async () => Response.json({ reviews: [wire], nextPageToken: "next-page" }) });
  const tool = createTools(f.capabilityDependencies);
  expect(await tool.invoke({ ...call, name: "list_reviews", input: { limit: 5, cursor: "previous-page" } }))
    .toEqual({ ok: true, value: { target: { account: "accounts/1", location: "locations/2" }, items: [review], cursor: "next-page" } });
  expect(f.calls[0].url.pathname).toBe("/v1alpha/locations/2/reviews");
  expect(f.calls[0].url.searchParams.get("pageSize")).toBe("5");
  expect(f.calls[0].url.searchParams.get("pageToken")).toBe("previous-page");
});

it.each(["missing", "changed", "saved", "unclear"] as const)("checks once before replying and reads back the result when the review is %s", async mode => {
  let reads = 0;
  let writes = 0;
  const reply = "Thank you for the kind words.";
  const f = fixture({ fetch: async (_url, init) => {
    if (init?.method === "PATCH") {
      writes++;
      expect(JSON.parse(String(init.body))).toEqual({ comment: reply });
      if (mode === "unclear") throw new Error("connection closed");
      return Response.json({ comment: reply });
    }
    reads++;
    if (mode === "missing") return new Response(null, { status: 404 });
    if (mode === "changed") return Response.json({ ...wire, comment: "Edited review" });
    if (reads === 1 || mode === "unclear") return Response.json(wire);
    return Response.json({ ...wire, reviewReply: { ...wire.reviewReply, comment: reply, updateTime: "2026-12-04T10:00:00Z" } });
  } });
  const result = await createTools(f.capabilityDependencies).invoke({ ...call, name: "reply_to_review", input: { target: { account: "accounts/1", location: "locations/2" }, review, text: reply } });
  if (mode === "missing" || mode === "changed") {
    expect(result).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(writes).toBe(0);
    expect(reads).toBe(1);
  } else {
    expect(result).toMatchObject({ ok: true, value: { status: mode === "saved" ? "published" : "unknown" } });
    expect(writes).toBe(1);
    expect(reads).toBe(2);
    expect(f.calls[1].url.pathname).toBe("/v1alpha/locations/2/reviews/review-one/reply");
  }
});
