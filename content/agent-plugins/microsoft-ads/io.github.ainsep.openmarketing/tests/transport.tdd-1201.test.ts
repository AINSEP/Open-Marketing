import { expect, it } from "vitest";
import { postMicrosoftAds, readBounded, requestMicrosoftAds } from "../src/transport.js";
import { statusRequest } from "../src/commands.js";
import { campaignPage, fixture } from "./fixtures.js";

const request = statusRequest({ accountId: "123", campaignIds: ["456"] });

it("maps a private HTTP 429 response to a static limit failure", async () => {
  const result = await postMicrosoftAds({ request, accessToken: "access", developerToken: "developer", accountId: "123", signal: new AbortController().signal,
    fetch: async (url, init) => {
      if (String(url) !== request.url || init?.method !== "POST" || init.body !== request.body) throw new Error("Unexpected Microsoft RPC");
      return new Response("private diagnostics", { status: 429 });
    },
  });
  expect(result).toEqual({ ok: false, error: { code: "limit_exceeded", message: "Microsoft Ads request limit_exceeded", retryable: false } });
});

it("preserves valid candidate data received as the RPC deadline expires", async () => {
  const f = fixture();
  const fetch: typeof globalThis.fetch = async (url, init) => {
    if (String(url) !== request.url || init?.method !== "POST" || init.body !== request.body) throw new Error("Unexpected Microsoft RPC");
    f.advanceTime({ milliseconds: 15000 });
    return Response.json(campaignPage);
  };
  const dependencies = { ...f.dependencies, fetch };
  expect(await requestMicrosoftAds({ dependencies, request })).toEqual({
    ok: false, error: { code: "expired", message: "Microsoft Ads request expired", retryable: false },
    receivedBody: campaignPage,
  });
});

it("concatenates stream chunks exactly at the declared byte ceiling", async () => {
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Uint8Array.of(17, 42));
      controller.enqueue(Uint8Array.of(0, 255));
      controller.close();
    },
  }));
  const result = await readBounded({ response, maxBytes: 4 });
  expect(result.ok && [...result.value]).toEqual([17, 42, 0, 255]);
});
