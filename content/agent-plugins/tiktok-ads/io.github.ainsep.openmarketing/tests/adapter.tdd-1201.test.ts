import { expect, it } from "vitest";
import { checkTikTokHalt, createTikTokAdsAdapter } from "../src/adapter.js";
import { advertiserResponse, binding, clock, haltPermit, invocation } from "./fixtures.js";

it("keeps the reviewed campaign list for a matching halt", () => {
  const request = haltPermit({ entityIds: ["456", "487"] }).request;
  expect(checkTikTokHalt({ binding, request })).toEqual({
    ok: true, value: { kind: "halt-stop", campaignIds: ["456", "487"] },
  });
});

it("rejects a halt whose approved arguments were changed", () => {
  const request = { ...haltPermit().request, entityIds: ["999"] };
  expect(checkTikTokHalt({ binding, request })).toEqual({
    ok: false, error: { code: "conflict", message: "TikTok halt arguments changed", retryable: false },
  });
});

it("rejects a halt pinned to a different deployment digest", () => {
  const request = { ...haltPermit().request, pluginDigest: "b".repeat(64) };
  expect(checkTikTokHalt({ binding, request })).toEqual({
    ok: false, error: { code: "forbidden", message: "TikTok halt binding mismatch", retryable: false },
  });
});

it("preserves the adapter account binding while a read is in flight", async () => {
  const configuration = { ...binding };
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const adapter = createTikTokAdsAdapter({
    binding: configuration, clock, observer: { observe() {} },
    gateway: { async invoke(input) {
      if (input.call.request.kind !== "get-advertiser" || input.call.accountId !== "123" ||
          input.effect.accountId !== "123" || input.call.connectionId !== "connection") throw new Error("Unexpected gateway read");
      entered.resolve();
      await gate.promise;
      return { ok: true, value: advertiserResponse };
    } },
  });
  const call = invocation({ command: { kind: "get-advertiser" } });
  const first = adapter.invoke(call);
  await entered.promise;
  configuration.accountId = "999";
  gate.resolve();
  for (const result of [await first, await adapter.invoke({ ...call, operationId: "new-read" })]) {
    expect(result.ok && result.value.data).toEqual({ code: 0, data: advertiserResponse.data });
  }
});
