import { expect, it } from "vitest";
import { createCampaignService, type CallOptions, type Outcome, type NeutralCampaignLaunch } from "../index.js";
import { context, fixture, value } from "./fixtures.js";

const campaign: NeutralCampaignLaunch = {
  schemaVersion: 2, operationId: "pause-source", name: "Pause me", objective: "traffic",
  schedule: { window: { start: 1000, end: 5000 }, timezone: "UTC" }, audience: { countries: ["US"] }, ads: [], creativeDigest: "a".repeat(64),
  targets: [{ pluginId: "fixture", connectionId: "connection", accountId: "account",
    dailyBudget: { minorUnits: 500, currency: "USD" }, expectedExposure: { minorUnits: 2000, currency: "USD" } }],
};

async function sent(required: { deployed?: boolean; pause?: "observed" | "unknown" } = {}) {
  const env = await fixture();
  const capabilities = required.pause === "unknown"
    ? { ...env.capabilities, async pause(input: Parameters<typeof env.capabilities.pause>[0], options?: CallOptions): Promise<Outcome<{ status: "observed" | "unknown"; configured: "active" | "paused" | "other" }>> {
        const result = await env.capabilities.pause(input, options);
        return result.ok ? { ok: true, value: { ...result.value, status: "unknown", configured: "active" } } : result;
      } }
    : env.capabilities;
  const service = createCampaignService({ ...env, capabilities,
    deployed: async () => ({ ok: true, value: required.deployed ?? true }) });
  const saved = value({ outcome: await service.saveLocal({ context, campaign, localState: "paused" }) });
  value({ outcome: await env.capabilities.createPaused({ context, draft: env.draft, campaignId: saved.campaignId, permitId: "permit" }) });
  return { env, service, campaignId: saved.campaignId };
}

it("pauses one sent campaign through the plugin capability", async () => {
  const f = await sent();
  expect(await f.service.pause({ context, campaignId: f.campaignId, deploymentOperationId: "deploy-1", operationId: "pause-1" }))
    .toEqual({ ok: true, value: { campaignId: f.campaignId, operationId: "pause-1", status: "paused", configured: "paused" } });
});

it("reports an unconfirmed cut instead of claiming the campaign paused", async () => {
  const f = await sent({ pause: "unknown" });
  expect(await f.service.pause({ context, campaignId: f.campaignId, deploymentOperationId: "deploy-1", operationId: "pause-1" }))
    .toMatchObject({ ok: true, value: { status: "unknown", configured: "active" } });
});

it("refuses a campaign that was not sent to the ad platform", async () => {
  const f = await sent({ deployed: false });
  expect(await f.service.pause({ context, campaignId: f.campaignId, deploymentOperationId: "deploy-1", operationId: "pause-1" }))
    .toMatchObject({ ok: false, error: { code: "conflict" } });
});

it("refuses an unavailable or foreign campaign before the provider call", async () => {
  const f = await sent();
  expect(await f.service.pause({ context, campaignId: "missing", deploymentOperationId: "deploy-1", operationId: "pause-1" }))
    .toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(await f.service.pause({ context: { ...context, scope: { ownerId: "owner", workspaceId: "other" } }, campaignId: f.campaignId, deploymentOperationId: "deploy-1", operationId: "pause-1" }))
    .toMatchObject({ ok: false, error: { code: "forbidden" } });
});

it("rejects a pause without a deployment identity", async () => {
  const f = await sent();
  expect(await f.service.pause({ context, campaignId: f.campaignId, deploymentOperationId: "", operationId: "pause-1" }))
    .toMatchObject({ ok: false, error: { code: "invalid_input" } });
});
