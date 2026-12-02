import { expect, it } from "vitest";
import { campaignDeploymentPlanSchema, deployCampaignPaused, readCampaignDeployment } from "../src/campaign-deployment.js";
import { translateCampaign } from "../src/campaign-translation.js";
import type { VkCredentials, VkDependencies } from "../src/ports.js";
import { createVkAdsAdapter } from "../src/transport.js";
import { account, context, fixture, invocation, retrievedAt } from "./fixtures.js";

const discovery = invocation({ command: { kind: "list_accounts" } });
const identity = { ok: true, value: { operationId: "fixture-operation", status: "succeeded", observedState: "unknown", data: {
  source: "vk_ads", accountId: "123", retrievedAt, timezone: null, items: [{ ...account, id: "123" }], nextOffset: null,
} } };

function refusal(required: { code: "forbidden" | "cancelled" | "expired" | "unavailable" }) {
  return { ok: false, error: { code: required.code, message: "VK request " + required.code, retryable: false } };
}

it("holds VK translation without reading opaque input", () => {
  const opaque = { get name() { throw new Error("opaque campaign data must stay unread"); } };
  expect(translateCampaign({ campaign: opaque, target: { accountId: "123" }, resolved: undefined })).toEqual({
    ok: false, error: { code: "unavailable", message: "VK campaign translation requires verified operation evidence", retryable: false },
  });
});

it("refuses every VK deployment plan", () => {
  for (const candidate of [null, undefined, { accountId: "123", desiredStatus: "PAUSED" }]) {
    const parsed = campaignDeploymentPlanSchema.safeParse(candidate);
    expect(parsed.success ? parsed.data : parsed.error.issues.map(issue => issue.code)).toEqual(["invalid_type"]);
  }
});

it("honors cancellation for both parked VK deployment operations", async () => {
  const f = fixture();
  const input = { context, operationId: "paused-cancel", plan: null, dependencies: f.dependencies };
  const options = { signal: AbortSignal.abort() };
  expect(await deployCampaignPaused({ ...input, checkpoint: null }, options)).toEqual(refusal({ code: "cancelled" }));
  expect(await readCampaignDeployment({ ...input, references: { campaign: "456" } }, options)).toEqual(refusal({ code: "cancelled" }));
});

it("holds VK creation and readback across repeated operations", async () => {
  const f = fixture();
  const dependencies: VkDependencies = { ...f.dependencies,
    credentials: { async access() { throw new Error("parked deployment must never access custody"); } },
    fetch: async () => { throw new Error("parked deployment must never dispatch"); },
  };
  const input = { context, operationId: "parked-first", plan: { desiredStatus: "PAUSED" }, dependencies };
  const checkpoint = () => { throw new Error("parked deployment must never checkpoint"); };
  expect(await deployCampaignPaused({ ...input, checkpoint })).toEqual(refusal({ code: "unavailable" }));
  expect(await readCampaignDeployment({ ...input, operationId: "parked-second", references: { campaign: "456" } })).toEqual(refusal({ code: "unavailable" }));
  expect(f.observer.observe.mock.calls).toEqual([]);
});

it("denies the campaign page after the workspace changes during identity lookup", async () => {
  const f = fixture();
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  const adapter = createVkAdsAdapter({ ...f.dependencies, async fetch(url, init) {
    if (String(url) === "https://ads.vk.ru/api/v3/user.json" && init?.method === "GET") {
      started.resolve();
      return response.promise;
    }
    return f.fetch(url, init);
  } });
  const pending = adapter.invoke(invocation());
  await started.promise;
  f.configuration.scope = { ...f.configuration.scope, workspaceId: "changed-workspace" };
  response.resolve(Response.json(account));
  expect(await pending).toEqual(refusal({ code: "forbidden" }));
  expect(f.fetch.mock.calls).toEqual([]);
});

it("makes a new VK credentials request after recovery from an expired token", async () => {
  const f = fixture();
  f.setCredential({ accessToken: "expired-token", expiresAt: retrievedAt });
  expect(await createVkAdsAdapter(f.dependencies).invoke(discovery)).toEqual(refusal({ code: "expired" }));
  f.setCredential({ accessToken: "new-token", expiresAt: retrievedAt + 1 });
  expect(await f.adapter.invoke(discovery)).toEqual(identity);
});

it("retains the VK port binding across discovery and a blocked campaign read", async () => {
  const f = fixture();
  let denied = false;
  const credentials: VkCredentials = { async access(input) {
    expect(input).toEqual({ connectionId: "fixture-connection", accountId: "123" });
    return denied ? { ok: false, error: { code: "forbidden", message: "private broker detail", retryable: false } }
      : { ok: true, value: { accessToken: "SYNTHETIC_SECRET" } };
  } };
  const adapter = createVkAdsAdapter({ ...f.dependencies, credentials });
  expect(await adapter.invoke(discovery)).toEqual(identity);
  denied = true;
  expect(await adapter.invoke(invocation())).toEqual(refusal({ code: "forbidden" }));
});

it("returns VK expiry when the deadline ends during a pending body read", async () => {
  const f = fixture();
  const reading = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const body = new ReadableStream<Uint8Array>({
    pull() { reading.resolve(); },
    cancel() { cancelled.resolve(); },
  }, { highWaterMark: 0 });
  const adapter = createVkAdsAdapter({ ...f.dependencies, async fetch(url, init) {
    expect([String(url), init?.method]).toEqual(["https://ads.vk.ru/api/v3/user.json", "GET"]);
    return new Response(body);
  } });
  const result = adapter.invoke(discovery);
  await reading.promise;
  f.deadlineController.abort();
  await cancelled.promise;
  expect(await result).toEqual(refusal({ code: "expired" }));
  expect(f.observer.observe.mock.calls).toEqual([[{
    operation: "vk-ads.list_accounts", outcome: "expired", correlationId: "correlation", traceId: "trace", runId: "run",
  }]]);
});
