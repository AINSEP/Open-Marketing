import { expect, it } from "vitest";
import { requestPinterest, resolveCredential } from "../src/transport.js";
import { accountPage, context, fixture, now } from "./fixtures.js";

const request = { method: "GET" as const, url: "https://api.pinterest.com/v5/ad_accounts?page_size=100" };
const credential = { accessToken: "fixture-token", expiresAt: now + 60000 };

it("cancels the HTTP 429 body before a second explicit fresh read", async () => {
  const f = fixture();
  const drained = Promise.withResolvers<string>();
  const body = new ReadableStream({ cancel() { drained.resolve("discarded"); } });
  const responses = [new Response(body, { status: 429 }), Response.json(accountPage)];
  const dependencies = { ...f.dependencies, fetch: (async (url, init) => {
    if (String(url) !== request.url || init?.method !== request.method || new Headers(init?.headers).get("Authorization") !== "Bearer fixture-token") {
      throw new Error("Unexpected Pinterest read");
    }
    const response = responses.shift();
    if (!response) throw new Error("Unexpected additional Pinterest read");
    return response;
  }) as typeof fetch };
  const input = { dependencies, request, context, credential, expectedStatus: 200 as const };
  expect(await requestPinterest(input)).toEqual({
    ok: false, error: { code: "limit_exceeded", message: "Pinterest request limit_exceeded", retryable: false },
  });
  expect(await drained.promise).toBe("discarded");
  expect(await requestPinterest(input)).toEqual({ ok: true, value: { status: 200, body: accountPage } });
});

it("releases a stalled body when the host deadline aborts during consumption", async () => {
  const reading = Promise.withResolvers<void>();
  const discarded = Promise.withResolvers<string>();
  const deadline = new AbortController();
  const response = new Response(new ReadableStream({
    pull() { reading.resolve(); },
    cancel() { discarded.resolve("discarded"); },
  }, { highWaterMark: 0 }));
  const f = fixture({ deadline: ({ timeoutMs }) => {
    if (timeoutMs !== 15000) throw new Error("Unexpected Pinterest deadline budget");
    return deadline.signal;
  } });
  const dependencies = { ...f.dependencies, fetch: (async (url, init) => {
    if (String(url) !== request.url || init?.method !== request.method || init?.signal?.aborted) throw new Error("Unexpected Pinterest read");
    return response;
  }) as typeof fetch };
  const pending = requestPinterest({ dependencies, request, context, credential });
  await reading.promise;
  deadline.abort(new DOMException("Deadline exceeded", "TimeoutError"));
  expect(await pending).toEqual({ ok: false, error: { code: "unavailable", message: "Pinterest request unavailable", retryable: false } });
  expect(await discarded.promise).toBe("discarded");
  expect(response.body?.locked).toBe(false);
});

it("rejects unsafe credential text before returning a bearer token", async () => {
  const f = fixture({ credential: { accessToken: "line\nbreak" } });
  expect(await resolveCredential({ dependencies: f.dependencies })).toEqual({
    ok: false, error: { code: "protocol_mismatch", message: "Pinterest request protocol_mismatch", retryable: false },
  });
});

it("blocks a request when the immediate authority fence has been withdrawn", async () => {
  const f = fixture({ response: () => { throw new Error("Revoked authorization must not reach Pinterest"); } });
  expect(await requestPinterest({ dependencies: f.dependencies, request, context, credential, isCurrent: () => false })).toEqual({
    ok: false, error: { code: "forbidden", message: "Pinterest request forbidden", retryable: false },
  });
  expect(f.calls).toEqual([]);
});
