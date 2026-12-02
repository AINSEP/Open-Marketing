import { expect, it } from "vitest";
import { translateCampaign } from "../src/campaign-translation.js";
import type { CampaignTranslationInput } from "../src/campaign-translation.js";
import { metadata, now } from "./fixtures.js";

const target = { accountId: metadata.accountId, dailyBudget: { minorUnits: 4321, currency: "USD" } };
const campaign: CampaignTranslationInput["campaign"] = {
  schemaVersion: 2, operationId: "launch", name: "Traffic", objective: "traffic",
  targets: [{ ...target, pluginId: "tiktok-ads", connectionId: "connection", expectedExposure: { minorUnits: 10000, currency: "USD" } }],
  schedule: { window: { start: now, end: now + 2 * 86400000 }, timezone: metadata.timezone },
  audience: { countries: ["CA", "US"] }, creativeDigest: "a".repeat(64),
  ads: [{ creativeId: "creative", destinationUrl: "https://example.com/signup" }],
};
const resolved = {
  accountId: metadata.accountId, currency: metadata.currency, currencyExponent: metadata.minorUnitExponent,
  timezone: metadata.timezone, creativeId: "creative", creativeDigest: campaign.creativeDigest,
  locations: [{ country: "US", id: "6252001" }, { country: "CA", id: "6251999" }],
  creative: { adFormat: "SINGLE_IMAGE", identityId: "identity", imageIds: ["image"], text: "Visit us", landingPageUrl: "https://example.com/signup" },
};

it("translates seeded USD cents into the exact campaign and group amounts", () => {
  let seed = 711;
  for (let sample = 0; sample < 36; sample++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const minorUnits = 1000 + seed % 500000;
    const current = { ...target, dailyBudget: { currency: "USD", minorUnits } };
    const result = translateCampaign({ campaign, target: current, resolved });
    const major = Number(String(Math.floor(minorUnits / 100)) + "." + String(minorUnits % 100).padStart(2, "0"));
    expect(result.ok && [result.value.campaign.budget, result.value.adgroup.budget]).toEqual([major, major]);
  }
});

it("keeps intent country order when resolved metadata arrives in reverse", () => {
  const result = translateCampaign({ campaign, target, resolved });
  expect(result.ok && result.value.adgroup.locationIds).toEqual(["6251999", "6252001"]);
});

it("refuses subsecond schedule changes without rounding", () => {
  const shifted = { ...campaign, schedule: { ...campaign.schedule, window: { ...campaign.schedule.window, start: now + 1 } } };
  expect(translateCampaign({ campaign: shifted, target, resolved })).toEqual({
    ok: false, error: { code: "not_implemented", message: "TikTok finite schedule requires exact UTC seconds before 2038", retryable: false },
  });
});
