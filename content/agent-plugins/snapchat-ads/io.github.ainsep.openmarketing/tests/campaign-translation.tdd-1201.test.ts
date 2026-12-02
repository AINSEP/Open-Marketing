import { expect, it } from "vitest";
import { campaignDeploymentPlanSchema, translateCampaign } from "../src/campaign-translation.js";
import type { CampaignTranslationInput } from "../src/campaign-translation.js";

const accountId = "11111111-1111-1111-1111-111111111111";
const campaignId = "33333333-3333-3333-3333-333333333333";
const scope = { ownerId: "owner", workspaceId: "workspace" };
const configuration = { scope, accountId, connectionId: "connection", currency: "USD", timezone: "America/Los_Angeles", apiVersion: "v1" as const, pluginDigest: "a".repeat(64) };
const creative = "22222222-2222-2222-2222-222222222222";
const now = Date.parse("2026-10-01T07:00:00Z");
const neutral: CampaignTranslationInput = {
  campaign: { name: "Website", objective: "traffic", schedule: { timezone: configuration.timezone, window: { start: now, end: now + 86400000 } },
    audience: { countries: ["US", "CA"] }, creativeIds: ["asset"], creativeDigest: "a".repeat(64) },
  target: { accountId, dailyBudget: { currency: "USD", minorUnits: 500 } },
  resolved: { accountId, currency: "USD", currencyExponent: 2, timezone: configuration.timezone, creativeId: "asset", creativeDigest: "a".repeat(64),
    providerCreativeId: creative, creativeAccountId: accountId, creativeType: "WEB_VIEW", bid: { currency: "USD", minorUnits: 1 } },
};

it("scales seeded USD cent amounts to equal campaign and squad micros", () => {
  let seed = 112;
  for (let sample = 0; sample < 32; sample++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const minorUnits = 500 + seed % 100000;
    const target = { ...neutral.target, dailyBudget: { currency: "USD", minorUnits } };
    const result = translateCampaign({ ...neutral, target });
    expect(result.ok && [result.value.campaign.daily_budget_micro, result.value.squad.daily_budget_micro]).toEqual([
      minorUnits * 10000, minorUnits * 10000,
    ]);
  }
});

it("rejects foreign creative ownership before constructing a paused plan", () => {
  const resolved = { ...neutral.resolved, creativeAccountId: campaignId };
  expect(translateCampaign({ ...neutral, resolved })).toEqual({
    ok: false, error: { code: "conflict", message: "Snapchat request conflict", retryable: false },
  });
});

it("rejects duration drift across the campaign and ad squad", () => {
  const result = translateCampaign(neutral);
  if (!result.ok) throw new Error("Fixture did not translate");
  const shifted = { ...result.value, squad: { ...result.value.squad, end_time: "2026-10-04T07:00:00Z" } };
  expect(campaignDeploymentPlanSchema.safeParse(shifted).success).toBe(false);
});
