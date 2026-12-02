import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginCapabilityDependencies } from "@open-marketing/contracts";
import { translateCampaign } from "../src/campaign-translation.ts";
import type { CampaignTranslationInput } from "../src/campaign-translation.ts";
import type { ToolName } from "../src/tool-name.ts";
import { createTools } from "../src/hosted.ts";
import { fixtureBinding, fixtureContext, fixtureTime } from "../src/fixture.ts";

const connection = { connectionId: fixtureBinding.connectionId, accountId: fixtureBinding.customerId };
const target = { ...connection, dailyBudget: { minorUnits: 4321, currency: "USD" } };
const schedule = { timezone: fixtureBinding.timezone, window: { start: fixtureTime + 86400000, end: fixtureTime + 172800000 } };
const campaign: CampaignTranslationInput["campaign"] = {
  schemaVersion: 2, operationId: "translated-campaign", name: "Regional Search", objective: "traffic", schedule,
  targets: [{ pluginId: "google-ads", ...target, expectedExposure: { currency: "USD", minorUnits: 20000 } }],
  audience: { countries: ["CA", "US"], searchTerms: ["ground coffee", "roast sampler"] },
  ads: [{ creativeId: "roast", destinationUrl: "https://example.test/roast?pack=1" }], creativeDigest: "f".repeat(64),
};
const resolved = {
  binding: fixtureBinding, currencyExponent: 2, creativeId: "roast", creativeDigest: campaign.creativeDigest,
  locations: [{ country: "US", id: "2840" }, { country: "CA", id: "2124" }], cpcBidMicros: "120000",
  headlines: ["Order coffee", "Fresh roast", "Sample two blends"], descriptions: ["Order the sampler online", "Pick your roast"],
  finalUrl: "https://example.test/resolved", euPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
};
const input = { campaign, target, resolved };

function translate(required: CampaignTranslationInput) {
  const result = translateCampaign(required);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

test("preserves seeded minor units when translating USD, JPY and KWD Search budgets", () => {
  let seed = 1201;
  const currencies = [["USD", 2, 10000n], ["JPY", 0, 1000000n], ["KWD", 3, 1000n]] as const;
  for (const [currency, currencyExponent, scale] of currencies) {
    for (let i = 0; i < 24; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const minorUnits = 1 + seed % 1000000;
      const actual = translate({
        ...input, target: { ...target, dailyBudget: { currency, minorUnits } },
        resolved: { ...resolved, currencyExponent, binding: { ...fixtureBinding, currency } },
      });
      assert.equal(actual.averageDailyBudgetMicros, String(BigInt(minorUnits) * scale));
      assert.equal(actual.currency, currency);
    }
  }
});

test("maps country IDs in intent order and binds only the selected advertisement destination", () => {
  const plan = translate(input);
  assert.deepEqual(plan, {
    name: campaign.name, currency: "USD", averageDailyBudgetMicros: "43210000", cpcBidMicros: "120000",
    startsAt: schedule.window.start, endsAt: schedule.window.end, geoTargetIds: ["2124", "2840"],
    keywords: [{ text: "ground coffee", matchType: "EXACT" }, { text: "roast sampler", matchType: "EXACT" }],
    headlines: resolved.headlines, descriptions: resolved.descriptions, finalUrl: campaign.ads[0].destinationUrl,
    euPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
  });
});

test("refuses a stale Google target connection and translates after it is corrected", () => {
  assert.deepEqual(translateCampaign({ ...input, target: { ...target, connectionId: "previous-installation" } }), {
    ok: false, error: { code: "conflict", message: "Google target differs from account binding", retryable: false },
  });
  assert.equal(translate(input).averageDailyBudgetMicros, "43210000");
});

test("refuses unresolved postal geography instead of falling back to country criteria", () => {
  const audience = { countries: ["US"], searchTerms: ["fresh coffee"], localTargeting: { kind: "postal", codes: ["94103"] } } as const;
  const candidate: CampaignTranslationInput = { ...input, campaign: { ...campaign, audience: {
    ...audience, countries: [...audience.countries], searchTerms: [...audience.searchTerms],
    localTargeting: { ...audience.localTargeting, codes: [...audience.localTargeting.codes] },
  } }, resolved: { ...resolved, postalCodes: [{ country: "CA", code: "94103", id: "91001" }] } };
  assert.deepEqual(translateCampaign(candidate), { ok: false, error: {
    code: "invalid_input", message: "Google location identifiers are incomplete or duplicated", retryable: false,
  } });
  const plan = translate({ ...candidate, resolved: { ...resolved, postalCodes: [{ country: "US", code: "94103", id: "91002" }] } });
  assert.deepEqual(plan.geoTargetIds, ["91002"]);
});

test("refuses target overrides before reading vendor resolution", () => {
  const result = translateCampaign({ campaign, target: { ...target, options: { placements: "display" } },
    get resolved() { throw new Error("Resolution must stay parked for unsupported targeting"); } });
  assert.deepEqual(result, { ok: false, error: {
    code: "not_implemented", message: "Google Search does not support custom placement, call-to-action, age range, or other target overrides", retryable: false,
  } });
});

test("refuses a fourth ad before reading vendor resolution", () => {
  const ads = Array.from({ length: 4 }, (_, index) => ({ creativeId: "creative-" + index, destinationUrl: "https://example.test/creative-" + index }));
  const result = translateCampaign({ campaign: { ...campaign, ads }, target,
    get resolved() { throw new Error("Resolution must stay parked for an unsupported sequence"); } });
  assert.deepEqual(result, { ok: false, error: {
    code: "not_implemented", message: "Google supports at most three responsive search ads", retryable: false,
  } });
});

test("keeps all five parked Google tools unavailable before reading credential or account facts", async () => {
  const configuration = { scope: fixtureBinding.scope, ...connection, pluginDigest: fixtureBinding.pluginDigest, settings: {} };
  const dependencies: PluginCapabilityDependencies = {
    configuration, clock: { now: () => fixtureTime }, observer: { observe() {} },
    async fetch() { throw new Error("Parked tools must never fetch"); },
    credentials: { async access() { throw new Error("Parked tools must never obtain credentials"); } },
    async wait() { throw new Error("Parked tools must never wait"); },
  };
  const tools = createTools(dependencies);
  const cases: [ToolName, unknown][] = [
    ["create_paused", { plan: translate(input) }], ["activate", { campaignId: "201" }],
    ["set_budget", { campaignId: "201", averageDailyBudgetMicros: "5000000" }],
    ["pause", { campaignId: "201" }], ["reconcile", {}],
  ];
  for (const [name, input] of cases) {
    assert.deepEqual(await tools.invoke({
      context: fixtureContext, connection, name, operationId: "parked-" + name, input, moneyExposure: null, requiredLimit: null,
    }), { ok: false, error: { code: "unavailable", message: "NEEDS: Google durable controlled-plan journal and verified billing evidence", retryable: false } });
  }
});
