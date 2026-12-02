import { expect, it } from "vitest";
import { createRedditAdsAdapter } from "../src/transport.js";
import { businessId, businessPage, fixture, invocation } from "./fixtures.js";

const url = "https://ads-api.reddit.com/api/v3/me/businesses?page.size=100";
const receipt = { ok: true, value: {
  operationId: "operation", status: "succeeded", observedState: "unknown",
  data: { businesses: [{ id: businessId, name: "Fixture business" }], nextPageToken: null, incomplete: false },
} };

it("maps a Reddit 429 to a sanitized non-retryable limit failure", async () => {
  const f = fixture();
  const adapter = createRedditAdsAdapter({ ...f.dependencies, fetch: async (input, init) => {
    if (String(input) !== url || init?.method !== "GET") throw new Error("Unexpected provider request");
    return new Response("upstream private details", { status: 429 });
  } });
  expect(await adapter.invoke(invocation())).toEqual({
    ok: false, error: { code: "limit_exceeded", message: "Reddit read failed (limit_exceeded)", retryable: false },
  });
});

it("permits a second explicit read after provider failure", async () => {
  const f = fixture();
  const responses = [new Response("private details", { status: 503 }), Response.json(businessPage)];
  const adapter = createRedditAdsAdapter({ ...f.dependencies, fetch: async (input, init) => {
    if (String(input) !== url || init?.method !== "GET") throw new Error("Unexpected provider request");
    const response = responses.shift();
    if (!response) throw new Error("Unexpected additional request");
    return response;
  } });
  expect(await adapter.invoke(invocation())).toEqual({
    ok: false, error: { code: "unavailable", message: "Reddit read failed (unavailable)", retryable: false },
  });
  expect(await adapter.invoke(invocation())).toEqual(receipt);
});

it("passes the injected 15-second deadline into the business request", async () => {
  const f = fixture();
  const deadline = new AbortController();
  const budgets: number[] = [];
  const adapter = createRedditAdsAdapter({
    ...f.dependencies,
    createDeadline: ({ timeoutMs }) => {
      budgets.push(timeoutMs);
      return deadline.signal;
    },
    fetch: async (input, init) => {
      if (String(input) !== url || init?.method !== "GET" || init.signal !== deadline.signal) throw new Error("Unexpected provider request");
      deadline.abort(new DOMException("Deadline exceeded", "TimeoutError"));
      init.signal.throwIfAborted();
      return Response.json(businessPage);
    },
  });
  expect(await adapter.invoke(invocation())).toEqual({
    ok: false, error: { code: "unavailable", message: "Reddit read failed (unavailable)", retryable: false },
  });
  expect(budgets).toEqual([15000]);
  expect(deadline.signal.reason).toEqual(new DOMException("Deadline exceeded", "TimeoutError"));
});
