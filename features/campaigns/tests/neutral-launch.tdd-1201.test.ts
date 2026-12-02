import { expect, it } from "vitest";
import type { NeutralCampaignLaunch } from "../index.js";
import { neutralCampaignLaunchSchema, neutralCampaignRecordSchema, saveNeutralCampaignSchema } from "../src/neutral-launch.js";
import { context, fixture, otherContext, revisionDigest, value } from "./fixtures.js";

const campaign: NeutralCampaignLaunch = {
  schemaVersion: 2, operationId: "neutral-launch-31", name: "Paused autumn campaign", objective: "leads",
  schedule: { window: { start: 0, end: 1 }, timezone: "UTC" },
  audience: { countries: ["US"], ageRange: { min: 21, max: 65 } },
  ads: [{ creativeId: "creative-1", destinationUrl: "https://example.test/autumn" }],
  creativeDigest: revisionDigest,
  targets: [{
    pluginId: "fixture", connectionId: "connection", accountId: "account",
    dailyBudget: { minorUnits: 1, currency: "USD" },
    expectedExposure: { minorUnits: 37, currency: "USD" },
  }],
};

function generatedCampaign(required: { index: number; seed: number }): NeutralCampaignLaunch {
  const { index, seed } = required;
  const budgets = [1, Number.MAX_SAFE_INTEGER, (seed % 100000) + 1];
  const countries = ["US", "CA", "GB", "JP"];
  const targets = countries.slice(0, (index % 4) + 1).map((country, slot) => {
    const currency = country === "JP" ? "JPY" : "USD";
    return {
      ...campaign.targets[0], accountId: "account-" + country,
      dailyBudget: { minorUnits: budgets[(index + slot) % budgets.length], currency },
      expectedExposure: { minorUnits: budgets[(index + slot + 1) % budgets.length], currency },
    };
  });
  return {
    ...campaign, operationId: "flight-" + seed,
    schedule: { timezone: "UTC", window: { start: seed, end: index % 2 === 0 ? seed + 1 : 8640000000000000 } },
    audience: { countries: countries.slice(0, (index % 4) + 1), ageRange: { min: (index % 60) + 1, max: 65 } },
    ads: Array.from({ length: (index % 20) + 1 }, (_, slot) => ({ ...campaign.ads[0], creativeId: "ad-" + slot })),
    targets,
  };
}

it("round-trips generated launch, save and record values with separate budgets and ordered collections", () => {
  let seed = 1201;
  for (let index = 0; index < 24; index += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const launch = generatedCampaign({ index, seed });
    const save = { context, campaign: launch };
    const record = { scope: context.scope, campaignId: "stored-" + seed, campaign: launch };

    expect(neutralCampaignLaunchSchema.safeParse(JSON.parse(JSON.stringify(launch)))).toEqual({ success: true, data: launch });
    expect(saveNeutralCampaignSchema.safeParse(JSON.parse(JSON.stringify(save)))).toEqual({ success: true, data: save });
    expect(neutralCampaignRecordSchema.safeParse(JSON.parse(JSON.stringify(record)))).toEqual({ success: true, data: record });
  }
});

it("rejects generated reversed ages and invalid time-window boundaries at their nested paths", () => {
  let seed = 0x91fe;
  for (let index = 0; index < 16; index += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const launch = generatedCampaign({ index, seed });
    const age = (seed % 80) + 2;
    const reversed = { ...launch, audience: { ...launch.audience, ageRange: { min: age, max: age - 1 } } };
    const emptyWindow = { ...launch, schedule: { ...launch.schedule, window: { start: seed, end: seed } } };
    const outsideEpoch = { ...launch, schedule: { ...launch.schedule, window: { start: seed, end: 8640000000000001 } } };

    expect(neutralCampaignLaunchSchema.safeParse(reversed).error?.issues.map(issue => issue.path)).toEqual([["audience", "ageRange"]]);
    expect(saveNeutralCampaignSchema.safeParse({ context, campaign: emptyWindow }).error?.issues.map(issue => issue.path))
      .toEqual([["campaign", "schedule", "window"]]);
    expect(neutralCampaignRecordSchema.safeParse({ scope: context.scope, campaignId: "stored", campaign: outsideEpoch }).error?.issues.map(issue => issue.path))
      .toEqual([["campaign", "schedule", "window"]]);
  }
});

it("rejects a repeated target identity even when its money fields are different", () => {
  let seed = 0x5da9;
  for (let index = 0; index < 16; index += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const launch = generatedCampaign({ index: index % 3, seed });
    const target = launch.targets[seed % launch.targets.length];
    const duplicate = { ...target, dailyBudget: { ...target.dailyBudget, minorUnits: 4 } };
    const result = neutralCampaignLaunchSchema.safeParse({ ...launch, targets: [...launch.targets, duplicate] });

    expect(result.error?.issues.map(issue => issue.path)).toEqual([["targets"]]);
  }
});

it("rejects deployment authority inside a neutral save or record", () => {
  const injected = { ...campaign, approvalId: "unrelated-approval" };
  const paths = [{ code: "unrecognized_keys", path: ["campaign"] }];

  expect(saveNeutralCampaignSchema.safeParse({ context, campaign: injected }).error?.issues.map(({ code, path }) => ({ code, path }))).toEqual(paths);
  expect(neutralCampaignRecordSchema.safeParse({ scope: context.scope, campaignId: "stored", campaign: injected }).error?.issues.map(({ code, path }) => ({ code, path }))).toEqual(paths);
});

it("persists one local neutral intent per scoped operation and refuses changed replay", async () => {
  const env = await fixture();
  const outcome = await env.service.saveLocal({ context, campaign: { ...campaign, name: "  Paused autumn campaign " } });
  const saved = neutralCampaignRecordSchema.parse(value({ outcome }));

  expect(saved.campaign).toEqual(campaign);
  expect(await env.service.saveLocal({ context, campaign })).toEqual({ ok: true, value: saved });
  expect(await env.service.saveLocal({ context, campaign: { ...campaign, objective: "sales" } })).toEqual({
    ok: false, error: { code: "conflict", message: "Neutral operation reused with changed intent", retryable: false },
  });
  expect(await env.service.getLocal({ context, campaignId: saved.campaignId })).toEqual({ ok: true, value: saved });
  expect(await env.service.getLocal({ context: otherContext, campaignId: saved.campaignId })).toEqual({ ok: true, value: null });
  expect(await env.jobs.get({ context, operationId: campaign.operationId })).toEqual({ ok: true, value: null });
  expect(await env.capabilities.readState({ context, campaignId: saved.campaignId, operationId: campaign.operationId, connectionId: "connection", accountId: "account" })).toEqual({
    ok: false, error: { code: "forbidden", message: "Provider account/campaign mismatch", retryable: false },
  });
});
