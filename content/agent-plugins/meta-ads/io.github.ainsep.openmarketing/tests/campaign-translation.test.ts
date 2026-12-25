import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { digest, failure } from "../src/boundary.js";
import { paymentFix, instagramFix } from "../src/connection-doctor.js";
import { pluginConfigurationSchema } from "@open-marketing/contracts";
import type { CampaignDeploymentRequired, PluginCapabilityDependencies } from "@open-marketing/contracts";
import { clock, context, observer, pluginDigest } from "./fixtures.js";
import { campaignDeploymentPlanSchema, encodeCommand, translateCampaign } from "../src/index.js";
import type { CampaignTranslationInput } from "../src/index.js";

const imageBytes = Uint8Array.of(0xff, 0xd8, 0xff, 1);
const assets = { readImage: async () => ({ ok: true as const, value: { bytes: imageBytes } }) };
const campaign: CampaignTranslationInput["campaign"] = {
  schemaVersion: 2, operationId: "launch",
  targets: [{ pluginId: "meta-ads", connectionId: "connection", accountId: "123", dailyBudget: { minorUnits: 4321, currency: "USD" }, expectedExposure: { minorUnits: 10000, currency: "USD" } }],
  name: "Traffic", objective: "traffic",
  schedule: { window: { start: 1791849600000, end: 1792022400000 }, timezone: "UTC" },
  audience: { countries: ["US"] },
  ads: [{ creativeId: "creative", destinationUrl: "https://example.test/landing" }],
  creativeDigest: createHash("sha256").update(imageBytes).digest("hex"),
};
const target = { connectionId: "connection", accountId: "123", dailyBudget: { minorUnits: 4321, currency: "USD" } };
const resolved = { accountId: "123", currency: "USD", currencyExponent: 2, timezone: "UTC", creativeId: "creative", creativeDigest: campaign.creativeDigest, vendorCreativeId: "987", ageMin: 18, ageMax: 65, specialAdCategories: [] };
const dependencies: PluginCapabilityDependencies = {
  configuration: pluginConfigurationSchema.parse({ scope: context.scope, connectionId: target.connectionId, accountId: target.accountId, pluginDigest, settings: {} }),
  clock, observer, wait: async () => ({ ok: true, value: undefined }),
  credentials: { access: async () => ({ ok: true, value: { accessToken: "fixture-token" } }) },
  fetch: async () => { throw new Error("Country/radius translation must not fetch"); },
};
const input: CampaignTranslationInput = { campaign, target, resolved, context, dependencies };
const liveInput = { ...input, resolved: null, assets };
const activeAccount = { account_id: "123", currency: "USD", timezone_name: "UTC", account_status: 1, funding_source: "private-billing" };

describe("Meta neutral translation", () => {
  it("translates countries and binds the v2 destination while vendor commands stay PAUSED", async () => {
    const readImage = vi.fn(assets.readImage);
    const candidate = { ...input, assets: { readImage } };
    const before = JSON.stringify(input);
    const translated = await translateCampaign(candidate);
    expect(translated.ok).toBe(true);
    if (!translated.ok) throw new Error("Expected translated fixture");
    expect(campaignDeploymentPlanSchema.safeParse(translated.value).success).toBe(true);
    expect(translated.value.ad?.destinationUrl).toBe(campaign.ads[0].destinationUrl);
    expect(translated.value.adset.schedule).toEqual(campaign.schedule.window);
    expect(readImage).not.toHaveBeenCalled();
    expect(translated.value.adset.targeting).toEqual({ countries: ["US"], age_min: 18, age_max: 65 });
    const { destinationUrl: _destinationUrl, ...ad } = translated.value.ad!;
    const commands = [
      translated.value.campaign,
      { ...translated.value.adset, campaignId: "456" },
      { ...ad, adsetId: "567" },
    ];
    const wire = commands.map(command => encodeCommand({ input: command, accountId: "123" }));
    for (const encoded of wire) { expect(encoded.ok).toBe(true); if (!encoded.ok) throw new Error("Expected encoded fixture"); expect(encoded.value.arguments.status).toBe("PAUSED"); }
    expect(wire[1]).toMatchObject({ value: { arguments: { daily_budget: "4321", start_time: "2026-10-13T00:00:00.000Z", end_time: "2026-10-15T00:00:00.000Z" } } });
    expect(JSON.stringify(wire)).not.toContain('"ACTIVE"'); expect(JSON.stringify(input)).toBe(before);
  });
  it.each([
    { ...input, campaign: { ...campaign, objective: "sales" } },
    { ...input, campaign: { ...campaign, name: "" } },
    { ...input, campaign: { ...campaign, audience: { countries: ["US"], searchTerms: ["tools"] } } },
    { ...input, campaign: { ...campaign, schedule: { ...campaign.schedule, window: { start: 1000, end: 1000 } } } },
    ...[{ specialAdCategories: undefined }, { specialAdCategories: ["HOUSING"] }, { vendorCreativeId: undefined }, { currencyExponent: 0 }, { currency: "JPY" }, { ageMin: 66 }, { ageMin: 65, ageMax: 18 }, { creativeDigest: "b".repeat(64) }, { accountId: "456" }, { timezone: "Asia/Tokyo" }].map(change => ({ ...input, resolved: { ...resolved, ...change } })),
  ] satisfies CampaignTranslationInput[])("returns typed non-retryable failure before producing a partial hierarchy", async candidate => {
    expect(await translateCampaign(candidate)).toMatchObject({ ok: false, error: { retryable: false } });
  });
  it.each([
    { ...campaign, ads: [{ ...campaign.ads[0], creativeId: "a" }, { ...campaign.ads[0], creativeId: "b" }] },
  ] satisfies CampaignTranslationInput["campaign"][])("never drops unsupported intent or reads metadata", async intent => {
    expect(await translateCampaign({ ...input, campaign: intent })).toMatchObject({ ok: false, error: { code: "not_implemented" } });
  });
  it("resolves exact postal matches to sorted opaque keys with read-only search and no input mutation", async () => {
    const requests: { url: URL; method: string | undefined }[] = [];
    const candidate: CampaignTranslationInput = { ...input,
      campaign: { ...campaign, audience: { countries: ["US"], localTargeting: { kind: "postal", codes: ["94304", "90210"] } } },
      dependencies: { ...dependencies, async fetch(url, init) {
        const parsed = new URL(String(url));
        requests.push({ url: parsed, method: init?.method });
        const code = parsed.searchParams.get("q");
        return Response.json({ data: [
          { key: "CA:decoy", name: code, type: "zip", country_code: "CA" },
          { key: "US:prefix", name: code + "0", type: "zip", country_code: "US" },
          { key: code === "94304" ? "zip-key-z" : "zip-key-a", name: ` ${code} `, type: "zip", country_code: "US", region: "extra descriptive field" },
        ] });
      } },
    };
    const before = JSON.stringify(candidate);
    const result = await translateCampaign(candidate);
    expect(result).toMatchObject({ ok: true, value: { adset: { targeting: { zips: [{ key: "zip-key-a" }, { key: "zip-key-z" }] } } } });
    if (!result.ok) throw new Error("Expected postal fixture");
    expect(result.value.adset.targeting).not.toHaveProperty("countries");
    expect(JSON.stringify(candidate)).toBe(before);
    expect(requests).toHaveLength(2);
    expect(requests.map(request => request.url.searchParams.get("q"))).toEqual(["94304", "90210"]);
    for (const request of requests) {
      expect(request.method).toBe("GET");
      expect(request.url.origin + request.url.pathname).toBe("https://graph.facebook.com/v26.0/search");
      expect(request.url.searchParams.get("type")).toBe("adgeolocation");
      expect(request.url.searchParams.get("location_types")).toBe('["zip"]');
      expect(request.url.searchParams.get("country_code")).toBe("US");
      expect(request.url.searchParams.get("limit")).toBe("100");
    }
    expect(requests.filter(request => request.method === "POST")).toHaveLength(0);
  });
  it.each([20, 21])("bounds postal targeting at 20 codes: %s", async count => {
    const codes = Array.from({ length: count }, (_, index) => String(90000 + index));
    const fetch = vi.fn<typeof globalThis.fetch>(async url => {
      const code = new URL(String(url)).searchParams.get("q");
      return Response.json({ data: [{ key: `US:${code}`, name: code, type: "zip", country_code: "US" }] });
    });
    const result = await translateCampaign({ ...input,
      campaign: { ...campaign, audience: { countries: ["US"], localTargeting: { kind: "postal", codes } } },
      dependencies: { ...dependencies, fetch },
    });
    if (count === 20) {
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("Expected 20 postal codes to translate");
      expect(result.value.adset.targeting.zips).toHaveLength(20);
      expect(fetch).toHaveBeenCalledTimes(20);
    } else {
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_input", message: "Use at most 20 postal codes, or a radius" } });
      expect(fetch).not.toHaveBeenCalled();
    }
  });
  it.each([
    { scenario: "not found", data: [], message: "Meta postal code not found" },
    { scenario: "ambiguous", data: [
      { key: "first-key", name: "94304", type: "zip", country_code: "US" },
      { key: "second-key", name: "94304", type: "zip", country_code: "US" },
    ], message: "Meta postal code ambiguous" },
    { scenario: "wrong country", data: [{ key: "CA:94304", name: "94304", type: "zip", country_code: "CA" }], message: "Meta postal code not found" },
  ])("refuses $scenario search results before producing a plan", async ({ data, message }) => {
    expect(await translateCampaign({ ...input,
      campaign: { ...campaign, audience: { countries: ["US"], localTargeting: { kind: "postal", codes: ["94304"] } } },
      dependencies: { ...dependencies, fetch: async () => Response.json({ data }) },
    })).toMatchObject({ ok: false, error: { code: "invalid_input", message, retryable: false } });
  });
  it("rejects supplied postal mappings before fetching", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    expect(await translateCampaign({ ...input,
      campaign: { ...campaign, audience: { countries: ["US"], localTargeting: { kind: "postal", codes: ["94304"] } } },
      resolved: { ...resolved, postalCodes: [{ country: "US", code: "94304", key: "US:94304" }] },
      dependencies: { ...dependencies, fetch },
    })).toMatchObject({ ok: false, error: { code: "invalid_input", retryable: false } });
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([1, 5.25, 80])("preserves radius coordinates and kilometers without country targeting: %s", async radiusKm => {
    const result = await translateCampaign({ ...input, campaign: { ...campaign,
      audience: { countries: ["US"], localTargeting: { kind: "radius", latitude: 37.441987, longitude: -122.143019, radiusKm } },
    } });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected radius fixture");
    expect(result.value.adset.targeting).toEqual({ custom_locations: [{ latitude: 37.441987, longitude: -122.143019, radius: radiusKm, distance_unit: "kilometer" }], age_min: 18, age_max: 65 });
  });
  it.each([0.5, 81])("refuses radius outside Meta's documented limits: %s", async radiusKm => {
    expect(await translateCampaign({ ...input, campaign: { ...campaign,
      audience: { countries: ["US"], localTargeting: { kind: "radius", latitude: 0, longitude: 0, radiusKm } },
    } })).toMatchObject({ ok: false, error: { code: "invalid_input", message: "Meta radius must be 1–80 km" } });
  });
  it("keeps existing unscheduled calls and rejects half-schedules/status injection", () => {
    const command = { kind: "create-adset", name: "Traffic", campaignId: "456", targeting: { countries: ["US"], age_min: 18, age_max: 65 }, billingEvent: "IMPRESSIONS", optimizationGoal: "LINK_CLICKS", dailyBudgetMinor: 4321 };
    expect(encodeCommand({ input: command, accountId: "123" })).toMatchObject({ ok: true, value: { arguments: { status: "PAUSED" } } });
    expect(encodeCommand({ input: { ...command, schedule: { start: 1000 } }, accountId: "123" }).ok).toBe(false);
    expect(encodeCommand({ input: { ...command, status: "ACTIVE" }, accountId: "123" }).ok).toBe(false);
  });
});

it("reads live USD facts and selects an owned Page for the reviewed image", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async url => String(url).includes("me/accounts")
    ? Response.json({ data: [{ id: "456", name: "Page" }, { id: "789", name: "Other" }] })
    : String(url).includes("/456?") ? Response.json({ id: "456", instagram_business_account: { id: "789" } })
    : Response.json(activeAccount));
  const live = { ...liveInput, dependencies: { ...dependencies, fetch } };
  expect(await translateCampaign(live)).toMatchObject({ ok: false, error: { code: "conflict", message: expect.stringContaining("456, 789") } });
  fetch.mockClear();
  expect(await translateCampaign({ ...live, target: { ...target, options: { pageId: "456", primaryText: "Hello", headline: "Headline" } } })).toMatchObject({ ok: true, value: { ad: { assetId: "creative", digest: campaign.creativeDigest, pageId: "456", message: "Hello", headline: "Headline", link: campaign.ads[0].destinationUrl } } });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/v26.0/act_123", "/v26.0/456"]);
  expect(new URL(String(fetch.mock.calls[0][0])).searchParams.get("fields")?.split(",")).toContain("account_status");
  expect(new URL(String(fetch.mock.calls[1][0])).searchParams.get("fields")).toBe("id,name,instagram_business_account");
  expect(await translateCampaign({ ...live, target: { ...target, dailyBudget: { minorUnits: 500, currency: "EUR" } } })).toMatchObject({ ok: false });
  expect(fetch.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
});

it.each([
  { id: "789", name: "Other" }, { name: "Missing ID" }, { id: "invalid", unexpected: "secret-token" },
])("refuses mismatched or malformed direct Pages without listing Pages", async page => {
  const fetch = vi.fn<typeof globalThis.fetch>(async url => new URL(String(url)).pathname.endsWith("/act_123")
    ? Response.json(activeAccount) : Response.json(page));
  const result = await translateCampaign({ ...liveInput, target: { ...target, options: { pageId: "456" } }, dependencies: { ...dependencies, fetch } });
  expect(result).toMatchObject({ ok: false, error: { code: page.id === "789" ? "conflict" : "invalid_input",
    message: page.id === "789" ? "Meta Page ID differs from options.pageId" : "Meta Page response must contain valid Page IDs and Instagram links" } });
  expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/v26.0/act_123", "/v26.0/456"]);
});

it.each([
  { data: [{ id: "456", name: "Page", instagram_business_account: { id: "789" } }] },
  { data: [{ id: "invalid" }] },
  { data: [{ id: "456", name: "Page" }], paging: { next: "private-pagination-url" } },
  { unexpected: "secret-token", error: { message: "private-error" } },
])("preserves Page discovery and returns a plain fix on parse failure", async pages => {
  const fetch = vi.fn<typeof globalThis.fetch>(async url => new URL(String(url)).pathname.endsWith("/act_123")
    ? Response.json(activeAccount) : Response.json(pages));
  const result = await translateCampaign({ ...liveInput, dependencies: { ...dependencies, fetch } });
  if ("unexpected" in pages) expect(result).toMatchObject({ ok: false, error: { message: "Meta Page response must contain valid Page IDs and Instagram links" } });
  else if (pages.data[0].id === "invalid") expect(result).toMatchObject({ ok: false, error: { message: "Meta Page response must contain valid Page IDs and Instagram links" } });
  else if ("paging" in pages) expect(result).toMatchObject({ ok: false, error: { code: "conflict" } });
  else expect(result).toMatchObject({ ok: true, value: { ad: { pageId: "456" } } });
  expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/v26.0/act_123", "/v26.0/me/accounts"]);
});

/** Account/Page/pixel reads share the real guarded encoder, with no live requests. */
function liveFixture(required: { options?: Record<string, string>; objective?: "traffic" | "leads" | "sales"; account?: unknown; page?: unknown; pixels?: unknown } = {}) {
  const reads: { method: string | undefined; path: string }[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    reads.push({ method: init?.method, path });
    if (path.endsWith("/adspixels")) return Response.json(required.pixels ?? { data: [{ id: "111" }, { id: "222" }] });
    if (path.endsWith("/act_123")) return Response.json(required.account ?? activeAccount);
    return Response.json(required.page ?? { id: "456", instagram_business_account: { id: "789" } });
  };
  const candidate = { ...liveInput, campaign: { ...campaign, objective: required.objective ?? "traffic" },
    target: { ...target, options: { pageId: "456", ...required.options } }, dependencies: { ...dependencies, fetch } };
  return { candidate, reads };
}
it.each(["facebook_feed", "instagram_feed"])("rejects unsupported explicit placements before preparing a spend card: %s", async placements => {
  const { candidate, reads } = liveFixture({ objective: "sales", options: { pixelId: "111", placements } });
  expect(await translateCampaign(candidate)).toMatchObject({ ok: false, error: { code: "invalid_input", message: "Meta supports automatic placements only." } });
  expect(reads).toEqual([]);
});
it("rejects unrecognized options and retains automatic targeting when placement is omitted", async () => {
  const bad = liveFixture({ options: { publisherPlatforms: "facebook" } });
  expect(await translateCampaign(bad.candidate)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(bad.reads).toEqual([]);
  const implicit = await translateCampaign(liveFixture().candidate);
  if (!implicit.ok) throw new Error("Expected automatic targeting");
  expect(implicit.value.adset.targeting).toEqual({ countries: ["US"], age_min: 18, age_max: 65 });
});
it.each([
  { status: 2, message: "Review the disabled ad account in Meta Account Quality" },
  { status: undefined, message: "Check the ad account status in Meta Business Settings" },
  { status: "1", message: "Check the ad account status in Meta Business Settings" },
])("blocks funded inactive or unverified accounts before preparation: $status", async ({ status, message }) => {
  const { candidate, reads } = liveFixture({ account: { ...activeAccount, account_status: status } });
  expect(await translateCampaign(candidate)).toMatchObject({ ok: false, error: { code: "conflict", message } });
  expect(reads).toEqual([{ path: "/v26.0/act_123", method: "GET" }]);
});
it.each(["start", "end"] as const)("rejects subsecond schedule.window.%s before any reads", async field => {
  const { candidate, reads } = liveFixture({ objective: "leads", options: { pixelId: "111" } });
  const window = { ...campaign.schedule.window, [field]: campaign.schedule.window[field] + 1 };
  const intent = { ...candidate.campaign, schedule: { ...campaign.schedule, window } };
  const before = JSON.stringify(intent);
  const readImage = vi.fn(assets.readImage);
  const scheduled = { ...candidate, campaign: intent, assets: { readImage } };
  expect(await translateCampaign(scheduled)).toMatchObject({ ok: false, error: {
    code: "invalid_input", message: `Meta schedule.window.${field} must use whole seconds and start must precede end`, retryable: false,
  } });
  expect(reads).toEqual([]);
  expect(readImage).not.toHaveBeenCalled();
  expect(JSON.stringify(intent)).toBe(before);
});
it.each([
  { scenario: "missing", bytes: null, expectedCode: "forbidden", message: "Select or re-upload the campaign image" },
  { scenario: "changed", bytes: Uint8Array.of(0xff, 0xd8, 0xff, 2), expectedCode: "conflict", message: "Select or re-upload the campaign image" },
  { scenario: "unsupported", bytes: Uint8Array.of(1, 2, 3), expectedCode: "invalid_input", message: "Select or re-upload the campaign image as JPEG or PNG" },
])("rejects $scenario local media before returning an approval plan", async ({ scenario, bytes, expectedCode, message }) => {
  const { candidate, reads } = liveFixture();
  const readImage = vi.fn<NonNullable<CampaignDeploymentRequired["assets"]>["readImage"]>(async () =>
    bytes ? { ok: true, value: { bytes } } : failure({ code: "forbidden", message: "private storage error" }));
  const creativeDigest = scenario === "unsupported" && bytes ? createHash("sha256").update(bytes).digest("hex") : campaign.creativeDigest;
  const reviewed = { ...candidate, campaign: { ...candidate.campaign, creativeDigest }, assets: { readImage } };
  expect(await translateCampaign(reviewed)).toMatchObject({ ok: false, error: { code: expectedCode, message, retryable: false } });
  expect(readImage).toHaveBeenCalledOnce();
  expect(readImage).toHaveBeenCalledWith({ assetId: "creative", maxBytes: 8 * 1024 * 1024 }, { signal: expect.any(AbortSignal) });
  expect(reads.every(read => read.method === "GET")).toBe(true);
});
it("accepts matching JPEG bytes with the whole-second schedule and no vendor mutation", async () => {
  const { candidate, reads } = liveFixture();
  const readImage = vi.fn(assets.readImage);
  const reviewed = { ...candidate, assets: { readImage } };
  expect(await translateCampaign(reviewed)).toMatchObject({ ok: true, value: {
    ad: { assetId: "creative", digest: campaign.creativeDigest }, adset: { schedule: campaign.schedule.window },
  } });
  expect(readImage).toHaveBeenCalledOnce();
  expect(reads.map(read => read.method)).toEqual(["GET", "GET"]);
});
it("prepares and serializes a live plan without a headline", async () => {
  const { candidate, reads } = liveFixture();
  const result = await translateCampaign(candidate);
  if (!result.ok) throw new Error(result.error.message);
  expect(Object.hasOwn(result.value.ad!, "headline")).toBe(false);
  expect(JSON.parse(JSON.stringify(result.value))).toEqual(result.value);
  expect(result.review).toMatchObject({ state: "paused", ages: { min: 18, max: 65 }, geography: "US" });
  expect(reads.map(read => read.method)).toEqual(["GET", "GET"]);
});
it.each([{ min: 17, max: 55 }, { min: 25, max: 66 }, { min: 55, max: 25 }])("refuses unsupported targeting ages %j", async ageRange => {
  expect(await translateCampaign({ ...input, campaign: { ...campaign, audience: { ...campaign.audience, ageRange } } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
});
it.each([
  { objective: "traffic" as const, expected: "OUTCOME_TRAFFIC", cta: "LEARN_MORE" },
  { objective: "leads" as const, expected: "OUTCOME_LEADS", cta: "SIGN_UP" },
  { objective: "sales" as const, expected: "OUTCOME_SALES", cta: "SHOP_NOW" },
])("translates $objective with explicit identity and default CTA", async row => {
  const f = liveFixture({ objective: row.objective, options: { pixelId: "111" } });
  expect(await translateCampaign(f.candidate)).toMatchObject({ ok: true, value: { campaign: { objective: row.expected }, ad: { instagramUserId: "789", callToAction: row.cta } } });
  expect(f.reads.every(read => read.method === "GET")).toBe(true);
});
it.each([
  { account: { ...activeAccount, funding_source: undefined }, message: paymentFix },
  { page: { id: "456" }, message: instagramFix },
  { options: { instagramUserId: "999" }, message: instagramFix },
])("returns setup blockers before a plan/card and makes zero creation requests", async ({ message, ...changes }) => {
  const f = liveFixture(changes);
  expect(await translateCampaign(f.candidate)).toMatchObject({ ok: false, error: { code: "conflict", message } });
  expect(f.reads.filter(read => read.method !== "GET")).toEqual([]);
});
it.each(["leads", "sales"] as const)("requires an owned pixel for %s before writes", async objective => {
  const missingOrForeign: Record<string, string>[] = [{}, { pixelId: "333" }];
  for (const options of missingOrForeign) {
    const f = liveFixture({ objective, options });
    expect(await translateCampaign(f.candidate)).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(f.reads.every(read => read.method === "GET")).toBe(true);
  }
});
it("reports an incomplete pixel list without claiming the pixel is missing", async () => {
  const pixels = { data: [{ id: "111" }], paging: { next: "private-pagination-url" } };
  const options = { pixelId: "222" };
  const { candidate, reads } = liveFixture({ objective: "sales", options, pixels });
  expect(await translateCampaign(candidate)).toMatchObject({ ok: false, error: {
    code: "conflict", message: "Meta returned an incomplete pixel list. Check the selected pixel in Meta Business Settings.",
  } });
  expect(reads).toEqual([{ path: "/v26.0/act_123/adspixels", method: "GET" }]);
  const matched = liveFixture({ objective: "sales", options: { pixelId: "111" }, pixels });
  expect(await translateCampaign(matched.candidate)).toMatchObject({ ok: true, value: { adset: { promotedObject: { pixel_id: "111" } } } });
  const complete = liveFixture({ objective: "sales", options, pixels: { data: pixels.data, paging: { cursors: { after: "terminal" } } } });
  expect(await translateCampaign(complete.candidate)).toMatchObject({ ok: false, error: { message: "Assign the selected pixel to this ad account in Meta Business Settings" } });
});
it.each(["traffic", "sales"] as const)("preserves transport failure and cancellation during %s setup reads", async objective => {
  const { candidate } = liveFixture({ objective, options: { pixelId: "111" } });
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}, { status: 503 }));
  const offline = { ...candidate, dependencies: { ...dependencies, fetch } };
  expect(await translateCampaign(offline)).toMatchObject({ ok: false, error: { code: "unavailable" } });
  expect(fetch).toHaveBeenCalledOnce();
  fetch.mockClear();
  expect(await translateCampaign(offline, { signal: AbortSignal.abort() })).toMatchObject({ ok: false, error: { code: "cancelled" } });
  expect(fetch).not.toHaveBeenCalled();
});
it("rejects unsupported CTA and accepts CONTACT_US", async () => {
  const bad = liveFixture({ options: { callToAction: "BUY_NOW" } });
  expect(await translateCampaign(bad.candidate)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(bad.reads).toEqual([]);
  expect(await translateCampaign(liveFixture({ options: { callToAction: "CONTACT_US" } }).candidate)).toMatchObject({ ok: true, value: { ad: { callToAction: "CONTACT_US" } } });
});
it("builds the creative from the ad's neutral copy and maps its CTA inside the plugin", async () => {
  const f = liveFixture({ options: { primaryText: "Old option text", headline: "Old option headline", callToAction: "LEARN_MORE" } });
  const copy = { headline: "Dewy Skin Tint Launch", primaryText: "Glow that lasts all day.", description: "Free shipping", callToAction: "shop_now" as const };
  const candidate = { ...f.candidate, campaign: { ...f.candidate.campaign, ads: [{ ...campaign.ads[0], ...copy }] } };
  expect(await translateCampaign(candidate)).toMatchObject({ ok: true, value: { ad: { message: copy.primaryText, headline: copy.headline,
    description: copy.description, callToAction: "SHOP_NOW" } } });
  expect(await translateCampaign(f.candidate)).toMatchObject({ ok: true, value: { ad: { message: "Old option text", headline: "Old option headline", callToAction: "LEARN_MORE" } } });
});
it("binds CTA, linked identity, objective and pixel into the reviewed plan digest", async () => {
  const cases = [
    liveFixture({ objective: "leads", options: { pixelId: "111" } }),
    liveFixture({ objective: "leads", options: { pixelId: "111", callToAction: "CONTACT_US" } }),
    liveFixture({ objective: "leads", options: { pixelId: "111", instagramUserId: "888" }, page: { id: "456", instagram_business_account: { id: "888" } } }),
    liveFixture({ objective: "sales", options: { pixelId: "111" } }),
    liveFixture({ objective: "leads", options: { pixelId: "222" } }),
  ];
  const digests: string[] = [];
  for (const candidate of cases) {
    const result = await translateCampaign(candidate.candidate);
    if (!result.ok) throw new Error("Expected valid digest fixture");
    digests.push(digest({ value: result.value }));
  }
  expect(new Set(digests).size).toBe(cases.length);
});

it("excludes the named custom audiences and says so in the review", async () => {
  const { candidate } = liveFixture({ options: { excludedAudienceIds: "902,901,902" } });
  expect(await translateCampaign(candidate)).toMatchObject({ ok: true,
    value: { adset: { targeting: { excluded_custom_audiences: [{ id: "901" }, { id: "902" }] } } },
    review: { geography: expect.stringContaining("; excluding custom audiences 901, 902") },
  });
});
it.each(["", "abc", "901,", "1,2,3,4,5,6,7,8,9,10,11"])("rejects a malformed excluded audience list before reading Meta: %s", async excludedAudienceIds => {
  const { candidate, reads } = liveFixture({ options: { excludedAudienceIds } });
  expect(await translateCampaign(candidate)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(reads).toEqual([]);
});

it("freezes each reviewed image and destination in a multi-ad plan", async () => {
  const { candidate } = liveFixture();
  const otherBytes = Uint8Array.of(0xff, 0xd8, 0xff, 2);
  const otherDigest = createHash("sha256").update(otherBytes).digest("hex");
  const other = { creativeId: "other-image", destinationUrl: "https://example.test/other", headline: "Other" };
  const intent = { ...candidate.campaign, ads: [...campaign.ads, other],
    creativeDigest: digest({ value: [campaign.creativeDigest, otherDigest] }) };
  const readImage = vi.fn<NonNullable<CampaignDeploymentRequired["assets"]>["readImage"]>(async ({ assetId }) =>
    assetId === "other-image" ? { ok: true, value: { bytes: otherBytes } } : assets.readImage());
  expect(await translateCampaign({ ...candidate, campaign: intent, assets: { readImage } })).toMatchObject({
    ok: true, value: { ads: [
      { assetId: "creative", digest: campaign.creativeDigest, destinationUrl: campaign.ads[0].destinationUrl },
      { assetId: "other-image", digest: otherDigest, destinationUrl: other.destinationUrl, headline: "Other" },
    ] },
  });
});

it("targets one gender and the exact-named interests, and says so in the review", async () => {
  const requests: URL[] = [];
  const result = await translateCampaign({ ...input,
    campaign: { ...campaign, audience: { countries: ["US"], gender: "female", interests: ["yoga", "Running"] } },
    dependencies: { ...dependencies, async fetch(url) {
      const parsed = new URL(String(url));
      requests.push(parsed);
      return Response.json({ data: parsed.searchParams.get("q") === "yoga"
        ? [{ id: "900", name: "Yoga" }, { id: "901", name: "Yoga pants" }]
        : [{ id: "800", name: "Running" }] });
    } },
  });
  expect(result).toMatchObject({ ok: true,
    value: { adset: { targeting: { genders: [2], flexible_spec: [{ interests: [{ id: "800" }, { id: "900" }] }] } } },
    review: { gender: "female", interests: ["Running", "Yoga"] } });
  expect(requests.map(url => url.searchParams.get("type"))).toEqual(["adinterest", "adinterest"]);
});
it.each([
  { data: [{ id: "901", name: "Yoga pants" }], message: 'Meta has no interest named "Yoga". Closest: Yoga pants. Use one exactly.' },
  { data: [{ id: "900", name: "Yoga" }, { id: "902", name: "yoga" }], message: 'Meta interest "Yoga" is ambiguous: several interests have that name' },
])("refuses an interest it cannot resolve exactly: $message", async ({ data, message }) => {
  expect(await translateCampaign({ ...input,
    campaign: { ...campaign, audience: { countries: ["US"], interests: ["Yoga"] } },
    dependencies: { ...dependencies, fetch: async () => Response.json({ data }) },
  })).toMatchObject({ ok: false, error: { code: "invalid_input", message } });
});

it("translates a lifetime budget into the ad set total and no daily figure", async () => {
  const { dailyBudget, ...rest } = target;
  const translated = await translateCampaign({ ...input, target: { ...rest, lifetimeBudget: dailyBudget } });
  expect(translated).toMatchObject({ ok: true, review: { lifetimeBudget: dailyBudget } });
  if (!translated.ok) throw new Error("Expected translated fixture");
  expect(translated.value.adset).toMatchObject({ lifetimeBudgetMinor: 4321 });
  expect(translated.value.adset.dailyBudgetMinor).toBeUndefined();
});

const housing = (audience: CampaignTranslationInput["campaign"]["audience"]) => ({ ...input, campaign: { ...campaign, specialCategory: "housing" as const, audience } });
it("declares the category with its countries and sends 18-65 whatever the account default is", async () => {
  const candidate = housing({ countries: ["US", "CA"] });
  const result = await translateCampaign({ ...candidate, resolved: { ...resolved, ageMin: 21, ageMax: 60 } });
  expect(result).toMatchObject({ ok: true, value: {
    campaign: { specialAdCategories: ["HOUSING"], specialAdCategoryCountry: ["CA", "US"] },
    adset: { targeting: { age_min: 18, age_max: 65 } },
  }, review: { specialCategory: "housing" } });
});
it("leaves a campaign without a category exactly as before", async () => {
  const result = await translateCampaign({ ...input, resolved: { ...resolved, ageMin: 21 } });
  if (!result.ok) throw new Error("Expected a plan");
  expect(result.value.campaign).toStrictEqual({ kind: "create-campaign", name: "Traffic", objective: "OUTCOME_TRAFFIC", specialAdCategories: [] });
  expect(result.value.adset.targeting).toStrictEqual({ countries: ["US"], age_min: 21, age_max: 65 });
  expect(result.review).not.toHaveProperty("specialCategory");
});
it.each([
  { audience: { countries: ["US"], ageRange: { min: 25, max: 65 } }, message: "Remove the age range" },
  { audience: { countries: ["US"], gender: "female" as const }, message: "Remove the gender" },
  { audience: { countries: ["US"], interests: ["yoga"] }, message: "Remove the interests" },
  { audience: { countries: ["US"], localTargeting: { kind: "postal" as const, codes: ["94304"] } }, message: "Remove the postal codes" },
  { audience: { countries: ["US"], localTargeting: { kind: "radius" as const, latitude: 0, longitude: 0, radiusKm: 24 } }, message: "at least 25 km" },
  { audience: { countries: ["FR"], localTargeting: { kind: "radius" as const, latitude: 0, longitude: 0, radiusKm: 14 } }, message: "at least 15 km" },
])("refuses restricted targeting and says what to change: $message", async ({ audience, message }) => {
  expect(await translateCampaign(housing(audience))).toMatchObject({ ok: false, error: { code: "invalid_input", message: expect.stringContaining(message) } });
});
it("refuses political ads in the European Union and for an existing creative", async () => {
  const political = ({ countries }: { countries: string[] }) => ({ ...input, campaign: { ...campaign, specialCategory: "politics" as const, audience: { countries } } });
  expect(await translateCampaign(political({ countries: ["DE"] }))).toMatchObject({ ok: false, error: { message: expect.stringContaining("European Union") } });
  expect(await translateCampaign(political({ countries: ["US"] }))).toMatchObject({ ok: false });
});
it.each([
  { subtype: "CUSTOM", expected: { ok: true } },
  { subtype: "LOOKALIKE", expected: { ok: false, error: { message: expect.stringContaining("Remove 555 from excludedAudienceIds") } } },
])("excludes a $subtype audience from a housing campaign only when Meta allows it", async ({ subtype, expected }) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ id: "555", subtype }));
  const candidate = housing({ countries: ["US"] });
  expect(await translateCampaign({ ...candidate, target: { ...target, options: { excludedAudienceIds: "555" } }, dependencies: { ...dependencies, fetch } })).toMatchObject(expected);
  expect(new URL(String(fetch.mock.calls[0][0])).pathname).toBe("/v26.0/555");
});

it("translates a native form selection without consulting a website pixel", async () => {
  const nativeLeadForm = { formId: "789", pageId: "456", formName: "Request a quote" };
  const calls: string[] = [];
  const candidate = { ...liveInput, campaign: { ...campaign, objective: "leads" as const },
    target: { ...target, nativeLeadForm }, dependencies: { ...dependencies, async fetch(url: Parameters<typeof fetch>[0]) {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      if (path.endsWith("/act_123")) return Response.json(activeAccount);
      if (path.endsWith("/456")) return Response.json({ id: "456", instagram_business_account: { id: "567" } });
      throw new Error("Unexpected read");
    } } };
  expect(await translateCampaign(candidate)).toMatchObject({ ok: true, value: { nativeLeadForm,
    adset: { optimizationGoal: "LEAD_GENERATION" }, ad: { pageId: "456", callToAction: "SIGN_UP" },
  }, review: { nativeLeadForm } });
  expect(calls.map(path => path.split("/").at(-1))).toEqual(["act_123", "456"]);
});
