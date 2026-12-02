import { expect, it } from "vitest";
import { translateCampaign } from "../src/campaign-translation.js";
import type { CampaignTranslationInput } from "../src/campaign-translation.js";
import { now } from "./fixtures.js";

const target = { accountId: "123", dailyBudget: { minorUnits: 4321, currency: "USD" } };
const campaign: CampaignTranslationInput["campaign"] = {
  schemaVersion: 2, operationId: "launch", name: "Traffic", objective: "traffic",
  targets: [{ ...target, pluginId: "linkedin-ads", connectionId: "connection", expectedExposure: { minorUnits: 10000, currency: "USD" } }],
  schedule: { window: { start: now, end: now + 86400000 }, timezone: "UTC" },
  audience: { countries: ["US"] }, creativeDigest: "a".repeat(64),
  ads: [{ creativeId: "creative", destinationUrl: "https://example.test/landing" }],
};

it("refuses a second creative as an unsupported launch shape", () => {
  const input = { ...campaign, ads: [...campaign.ads, { ...campaign.ads[0], creativeId: "second-creative" }] };
  expect(translateCampaign({ campaign: input, target, resolved: null })).toEqual({
    ok: false, error: { code: "not_implemented", message: "LinkedIn supports country-only traffic with one existing post", retryable: false },
  });
});

it("refuses an unverified destination without dereferencing metadata", () => {
  expect(translateCampaign({ campaign, target, get resolved() { throw new Error("Must not use unverified evidence"); } })).toEqual({
    ok: false, error: { code: "not_implemented", message: "LinkedIn existing post metadata cannot verify the requested destination URL", retryable: false },
  });
});
