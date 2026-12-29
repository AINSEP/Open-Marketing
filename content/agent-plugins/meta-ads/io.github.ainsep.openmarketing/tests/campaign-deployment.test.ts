import { createHash } from "node:crypto";
import { uploadAdImage } from "../src/ad-image.js";
import { expect, it } from "vitest";
import { campaignDeploymentPlanSchema, createCapabilities, deployCampaignPaused, readCampaignDeployment, translateCampaign } from "../src/index.js";
import { pluginConfigurationSchema } from "@open-marketing/contracts";
import type { CampaignDeploymentRequired, CallContext, PluginCapabilityDependencies } from "@open-marketing/contracts";
const context: CallContext = { scope: { ownerId: "owner", workspaceId: "workspace" }, principal: { kind: "service", serviceId: "campaigns" }, correlationId: "correlation", traceId: "trace" };
const plan = { campaign: { kind: "create-campaign", name: "Traffic", objective: "OUTCOME_TRAFFIC", specialAdCategories: [] },
  adset: { kind: "create-adset", name: "Traffic", campaignId: { from: "campaign" }, targeting: { countries: ["US"], age_min: 18, age_max: 65 }, billingEvent: "IMPRESSIONS", optimizationGoal: "LINK_CLICKS", dailyBudgetMinor: 4321, schedule: { start: 1791849600000, end: 1792022400000 } },
  ad: { kind: "create-ad", name: "Traffic", adsetId: { from: "adset" }, creativeId: "987", destinationUrl: "https://example.test/landing" } };
type DeploymentPlan = typeof plan;
const creative = { id: "987", account_id: "123", object_story_spec: { link_data: { link: plan.ad.destinationUrl } } };
type FixtureOptions = { committedPost?: number; duplicateAdset?: boolean; badAck?: boolean; failPost?: number; checkpointFail?: number; change?: Record<string, unknown>; readFailure?: boolean; readId?: string };
/** Simulate a scoped read or its failure; optional drift affects just the selected row. */
function readFixtureResponse(required: { url: string; rows: Map<string, object>; options: FixtureOptions }): Response {
  const { url, rows, options } = required;
  const path = new URL(url).pathname;
  const id = path.split("/").at(-1)!;
  if (path === "/v26.0/201/adsets") {
    const adset = rows.get("202");
    return Response.json({ data: options.duplicateAdset ? [adset, { ...adset, id: "999" }] : [adset] });
  }
  if (options.readFailure && id !== "987") throw new Error("read unavailable");
  return Response.json({ ...rows.get(id), ...(id === (options.readId ?? "202") ? options.change : {}) });
}
/** Store decoded Graph fields before returning a synthetic create ACK. Fixed-size fixture data. */
function createFixtureResponse(required: { body: Record<string, string>; id: string; rows: Map<string, object>; badAck?: boolean }): Response {
  const { body, id, rows } = required;
  const row: Record<string, unknown> = { ...body, id, account_id: "123", configured_status: body.status };
  for (const key of ["targeting", "special_ad_categories", "special_ad_category_country", "creative", "promoted_object"]) if (body[key]) row[key] = JSON.parse(body[key]);
  if (body.creative) row.creative = { id: JSON.parse(body.creative).creative_id };
  delete row.status; delete row.bid_strategy; rows.set(id, row);
  return Response.json(required.badAck ? { id: "bad" } : { id });
}
/** Real bounded Graph transport, synthetic responses, and the owning job's checkpoint double. */
function fixture(options: FixtureOptions = {}) {
  const calls: { url: string; body: Record<string, string>; method: string }[] = [];
  const rows = new Map<string, object>([["987", creative]]); const checkpoints: object[] = []; const intents = new Set<string>();
  let posts = 0; let credentials = 0; let denied = false;
  const dependencies: PluginCapabilityDependencies = {
    configuration: pluginConfigurationSchema.parse({ scope: context.scope, connectionId: "connection", accountId: "123", pluginDigest: "a".repeat(64), settings: {} }),
    credentials: { async access() { credentials++; return denied ? { ok: false, error: { code: "forbidden", message: "Server dispatch denied", retryable: false } } : { ok: true, value: { accessToken: "synthetic-secret" } }; } },
    clock: { now: () => 1790000000000 }, observer: { observe() {} }, wait: async () => ({ ok: true, value: undefined }),
    fetch: async (url, init) => {
      const body = Object.fromEntries(new URLSearchParams(String(init?.body ?? ""))); const method = init?.method ?? "GET";
      calls.push({ url: String(url), body, method }); expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer synthetic-secret");
      if (method === "GET") return readFixtureResponse({ url: String(url), rows, options });
      posts++; if (posts === options.failPost) throw new Error("ambiguous write");
      if (new URL(String(url)).pathname === "/v26.0/201/users")
        return Response.json({ audience_id: "201", num_received: 1, num_invalid_entries: 0 });
      const result = createFixtureResponse({ body, id: String(200 + posts), rows, badAck: options.badAck });
      return posts === options.committedPost ? new Response(null, { status: 503 }) : result;
    },
  };
  const input: CampaignDeploymentRequired = { context, operationId: "launch", connectionId: "connection", accountId: "123", plan, dependencies, saved: { references: {}, record: null },
    async checkpoint(event) { checkpoints.push(event); if (checkpoints.length === options.checkpointFail || (event.phase === "dispatch" && intents.has(event.step))) return { ok: false, error: { code: "conflict", message: "stop", retryable: false } }; if (event.phase === "dispatch") intents.add(event.step); return { ok: true, value: undefined }; } };
  return { input, calls, checkpoints, deny: () => { denied = true; }, counts: () => ({ posts, credentials }) };
}
it("creates PAUSED in order with actual Graph nested fields and reads the whole scoped hierarchy", async () => {
  const f = fixture(); const result = await deployCampaignPaused(f.input);
  expect(result).toMatchObject({ ok: true, value: { status: "acknowledged", references: { campaign: "201", adset: "202", ad: "203" } } });
  expect(f.calls.map(call => call.method)).toEqual(["GET", "POST", "POST", "POST", "GET", "GET", "GET"]);
  expect(new URL(f.calls[0].url).pathname).toBe("/v26.0/987");
  expect(f.calls[2].body.bid_strategy).toBe("LOWEST_COST_WITHOUT_CAP");
  expect(f.calls[2].body.campaign_id).toBe("201"); expect(f.calls[3].body.adset_id).toBe("202");
  expect(JSON.parse(f.calls[2].body.targeting)).toEqual({ geo_locations: { countries: ["US"] }, age_min: 18, age_max: 65, targeting_automation: { advantage_audience: 0 } });
  expect(JSON.parse(f.calls[3].body.creative)).toEqual({ creative_id: "987" }); expect(f.calls[2].body.daily_budget).toBe("4321");
  expect(f.checkpoints).toHaveLength(6); expect(JSON.stringify(result)).not.toContain("synthetic-secret");
  expect(f.calls.every(call => new URL(call.url).pathname.startsWith("/v26.0/"))).toBe(true);
});

it.each([
  { object_story_spec: { link_data: { link: "https://example.test/other" } } },
  { account_id: "999" },
  { object_story_spec: { link_data: { link: plan.ad.destinationUrl, child_attachments: [] } } },
  { object_story_spec: { video_data: { call_to_action: { value: { link: plan.ad.destinationUrl } } } } },
  { object_story_spec: undefined, object_story_id: "123_456" },
  { asset_feed_spec: { link_urls: [{ website_url: plan.ad.destinationUrl }] } },
])("refuses conflicting or unsupported creative evidence before all writes/checkpoints: %j", async change => {
  const f = fixture({ readId: "987", change });
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: false, error: { code: "conflict", retryable: false } });
  expect(f.calls.map(call => call.method)).toEqual(["GET"]);
  expect(f.counts().posts).toBe(0); expect(f.checkpoints).toEqual([]);
});
it("ignores creative tracking tags and transmits only the existing creative ID", async () => {
  const f = fixture({ readId: "987", change: { url_tags: "utm_source=fixture" } });
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: { status: "acknowledged" } });
  expect(JSON.parse(f.calls[3].body.creative)).toEqual({ creative_id: "987" });
  expect(f.calls.filter(call => call.method === "POST").every(call => !JSON.stringify(call.body).includes(plan.ad.destinationUrl))).toBe(true);
});
it("returns pre-flight transport refusal unchanged without checkpoints", async () => {
  const f = fixture(); f.deny();
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(f.calls).toEqual([]); expect(f.checkpoints).toEqual([]);
});
it("acknowledges reordered postal readback with descriptive fields and default location types", async () => {
  const zips = [{ key: "US:90210" }, { key: "US:94304" }];
  const f = fixture({ change: { targeting: { age_min: 18, age_max: 65, geo_locations: {
    zips: [{ key: "US:94304", name: "94304", country: "US", region_id: "1", primary_city_id: "2" }, { key: "US:90210", name: "90210" }], location_types: ["home", "recent"],
  } } } });
  f.input.plan = { ...plan, adset: { ...plan.adset, targeting: { zips, age_min: 18, age_max: 65 } } };
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: { status: "acknowledged" } });
  expect(JSON.parse(f.calls[2].body.targeting)).toEqual({ geo_locations: { zips }, age_min: 18, age_max: 65 });
});
it.each([
  { custom_locations: [{ latitude: 37.441987, longitude: -122.143019, radius: 6, distance_unit: "kilometer" }] },
  { custom_locations: [{ latitude: 37.441988, longitude: -122.143019, radius: 5.25, distance_unit: "kilometer" }] },
  { custom_locations: [{ latitude: 37.441987, longitude: -122.143018, radius: 5.25, distance_unit: "kilometer" }] },
  { custom_locations: [{ latitude: 37.441987, longitude: -122.143019, radius: 5.25, distance_unit: "mile" }] },
  { regions: [{ key: "1" }] },
  { countries: ["US"] },
])("acknowledges a radius, then rejects geography drift during GET-only reconciliation: %j", async change => {
  const custom_locations = [{ latitude: 37.441987, longitude: -122.143019, radius: 5.25, distance_unit: "kilometer" }];
  const options: FixtureOptions = { change: { targeting: { age_min: 18, age_max: 65,
    geo_locations: { custom_locations: [{ ...custom_locations[0], address_string: "Palo Alto" }], location_types: ["home", "recent"] },
  } } };
  const f = fixture(options);
  f.input.plan = { ...plan, adset: { ...plan.adset, targeting: { custom_locations, age_min: 18, age_max: 65 } } };
  const deployed = await deployCampaignPaused(f.input);
  expect(deployed).toMatchObject({ ok: true, value: { status: "acknowledged", references: { campaign: "201", adset: "202", ad: "203" } } });
  expect(JSON.parse(f.calls[2].body.targeting)).toEqual({ geo_locations: { custom_locations }, age_min: 18, age_max: 65, targeting_automation: { advantage_audience: 0 } });
  options.change = { targeting: { age_min: 18, age_max: 65, geo_locations: { custom_locations, ...change } } };
  const start = f.calls.length;
  expect(await readCampaignDeployment({ ...f.input, saved: { references: { campaign: "201", adset: "202", ad: "203" }, record: null } })).toMatchObject({ ok: true, value: { status: "unknown", entityIds: ["201", "202", "203"] } });
  expect(f.calls.slice(start).every(call => call.method === "GET")).toBe(true);
  expect(f.counts().posts).toBe(3);
});
it.each([
  {},
  { countries: ["US"], zips: [{ key: "US:94304" }] },
  { countries: ["US"], custom_locations: [{ latitude: 0, longitude: 0, radius: 5, distance_unit: "kilometer" }] },
  { custom_locations: [{ latitude: 91, longitude: 0, radius: 5, distance_unit: "kilometer" }] },
])("refuses absent, mixed or malformed deployment geography before credentials: %j", async geo => {
  const f = fixture();
  f.input.plan = { ...plan, adset: { ...plan.adset, targeting: { ...geo, age_min: 18, age_max: 65 } } };
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(f.counts()).toEqual({ posts: 0, credentials: 0 }); expect(f.checkpoints).toEqual([]);
});

it.each([{ failPost: 2 }, { checkpointFail: 2 }])("retains first ID and stops on partial failure: %j", async options => {
  const f = fixture(options); expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: { status: "unknown", references: { campaign: "201" } } });
  expect(f.counts().posts).toBe(options.failPost ? 2 : 1);
});
it("sends excluded custom audiences beside geography and accepts the reordered, named readback", async () => {
  const geo = { countries: ["US"] };
  const f = fixture({ change: { targeting: { geo_locations: geo, age_min: 18, age_max: 65,
    excluded_custom_audiences: [{ id: "902", name: "Customers" }, { id: "901", name: "Trial users" }] } } });
  const plan = f.input.plan as DeploymentPlan;
  const excluded_custom_audiences = [{ id: "901" }, { id: "902" }];
  f.input.plan = { ...plan, adset: { ...plan.adset, targeting: { ...geo, excluded_custom_audiences, age_min: 18, age_max: 65 } } };
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: { status: "acknowledged" } });
  expect(JSON.parse(f.calls[2].body.targeting)).toEqual({ geo_locations: geo, age_min: 18, age_max: 65, excluded_custom_audiences, targeting_automation: { advantage_audience: 0 } });
});

it("populates a separate exclusion audience in the bound account before ad creation", async () => {
  const f = fixture();
  const emailSha256 = "e".repeat(64);
  f.input.plan = { ...plan, savedAudienceExclusion: true,
    adset: { ...plan.adset, targeting: { ...plan.adset.targeting, excluded_custom_audiences: [{ id: "901" }] } } };
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(f.counts().posts).toBe(0);

  f.input.exclusionMembers = { send: ({ add }) => add({ emailSha256 }) };
  const deployed = await deployCampaignPaused(f.input);
  expect(deployed).toMatchObject({ ok: true, value: { status: "acknowledged", references: { exclusion: "201", campaign: "203" }, entityIds: ["203", "204", "205"] } });
  const writes = f.calls.filter(call => call.method === "POST");
  expect(writes.map(call => new URL(call.url).pathname)).toEqual([
    "/v26.0/act_123/customaudiences", "/v26.0/201/users", "/v26.0/act_123/campaigns", "/v26.0/act_123/adsets", "/v26.0/act_123/ads",
  ]);
  expect(JSON.parse(writes[1].body.payload)).toEqual({ schema: "EMAIL_SHA256", data: [emailSha256] });
  expect(JSON.parse(writes[3].body.targeting).excluded_custom_audiences).toEqual([{ id: "201" }, { id: "901" }]);
  expect(f.calls.map(call => [call.method, new URL(call.url).pathname])).toContainEqual(["GET", "/v26.0/201"]);
  expect(JSON.stringify(f.checkpoints)).not.toContain(emailSha256);
});

it("stops a saved exclusion before uploading when the new audience belongs to another account", async () => {
  const f = fixture({ readId: "201", change: { account_id: "999" } });
  f.input.plan = { ...plan, savedAudienceExclusion: true };
  f.input.exclusionMembers = { send: ({ add }) => add({ emailSha256: "e".repeat(64) }) };
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(f.calls.filter(call => call.method === "POST").map(call => new URL(call.url).pathname)).toEqual(["/v26.0/act_123/customaudiences"]);
});

it("recovers the uniquely marked ad set after a committed 503 without creating again", async () => {
  const options: FixtureOptions = { committedPost: 2 };
  const f = fixture(options);
  const adsetName = `Traffic [om:${"a".repeat(40)}]`;
  f.input.plan = { ...plan, adset: { ...plan.adset, name: adsetName } };
  const first = await deployCampaignPaused(f.input);
  expect(first).toMatchObject({ ok: true, value: { status: "unknown", references: { campaign: "201" } } });
  expect(f.checkpoints.at(-1)).toMatchObject({ step: "adset", phase: "dispatch", record: { adsetName } });
  const dispatch = f.checkpoints.at(-1) as { record: unknown };
  const saved = { references: { campaign: "201" }, record: dispatch.record };
  const start = f.calls.length;
  const recovered = await readCampaignDeployment({ ...f.input, saved });
  expect(recovered).toMatchObject({ ok: true, value: { status: "unknown", references: { campaign: "201", adset: "202" }, entityIds: ["201", "202"] } });
  expect(f.calls.slice(start).map(call => [call.method, new URL(call.url).pathname])).toEqual([
    ["GET", "/v26.0/201"], ["GET", "/v26.0/201/adsets"], ["GET", "/v26.0/202"],
  ]);
  options.duplicateAdset = true;
  expect(await deployCampaignPaused({ ...f.input, saved })).toMatchObject({ ok: true, value: { status: "unknown", references: { campaign: "201" }, entityIds: ["201"] } });
  expect(f.counts().posts).toBe(2);
});

it("rejects malformed ACK and never advances or retries an existing dispatch intent", async () => {
  const f = fixture({ badAck: true }); expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: { status: "unknown", entityIds: [] } });
  await deployCampaignPaused(f.input); expect(f.counts().posts).toBe(1);
});
it.each([{ account_id: "999" }, { campaign_id: "999" }, { configured_status: "ACTIVE" }, { daily_budget: "1" }, { start_time: "invalid" }, { targeting: {} }])("readback drift stays unknown without losing IDs: %j", async change => {
  const f = fixture({ change }); expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: { status: "unknown", entityIds: ["201", "202", "203"] } });
});
it("read failure preserves all IDs; reconciliation is GET-only", async () => {
  const f = fixture({ readFailure: true }); expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: { status: "unknown", entityIds: ["201", "202", "203"] } });
  const start = f.calls.length; await readCampaignDeployment({ ...f.input, saved: { references: { campaign: "201", adset: "202", ad: "203" }, record: null } });
  expect(f.calls.slice(start).every(call => call.method === "GET")).toBe(true); expect(f.counts().posts).toBe(3);
});
it("cancelled and invalid complete plans cause zero credential and network access", async () => {
  const f = fixture(); await deployCampaignPaused(f.input, { signal: AbortSignal.abort() });
  expect((await deployCampaignPaused({ ...f.input, plan: { ...plan, ad: { ...plan.ad, status: "ACTIVE" } } })).ok).toBe(false);
  expect(f.counts()).toEqual({ posts: 0, credentials: 0 }); expect(f.calls).toEqual([]);
});
it("requires creative readback and obeys dispatch-time denial after a checkpoint", async () => {
  const f = fixture({ readId: "203", change: { creative: { id: "999" } } }); expect(await deployCampaignPaused(f.input)).toMatchObject({ value: { status: "unknown", entityIds: ["201", "202", "203"] } });
  const denied = fixture(); denied.input.checkpoint = async () => { denied.deny(); return { ok: true, value: undefined }; };
  await deployCampaignPaused(denied.input); expect(denied.counts().posts).toBe(0); expect(denied.calls.map(call => call.method)).toEqual(["GET"]);
});

it("canonical deployment stays paused, reconciles saved evidence and denies foreign configuration before checkpoints", async () => {
  const calls: { method: string; url: string }[] = [];
  const rows = new Map<string, object>([["987", creative]]); let posts = 0; let checkpoints = 0;
  const dependencies: PluginCapabilityDependencies = {
    configuration: pluginConfigurationSchema.parse({ scope: context.scope, connectionId: "connection", accountId: "123", pluginDigest: "a".repeat(64), settings: {} }),
    credentials: { access: async () => ({ ok: true, value: { accessToken: "fixture-token", expiresAt: 1799999999999, secrets: { unrelated: "s3cret-fixture" } } }) },
    clock: { now: () => 1790000000000 }, observer: { observe() {} }, wait: async () => ({ ok: true, value: undefined }),
    fetch: async (url, init) => {
      const method = init?.method ?? "GET"; calls.push({ method, url: String(url) });
      if (method === "GET") return readFixtureResponse({ url: String(url), rows, options: {} });
      posts++;
      return createFixtureResponse({ body: Object.fromEntries(new URLSearchParams(String(init?.body))), id: String(200 + posts), rows });
    },
  };
  const required: CampaignDeploymentRequired = { context, operationId: "canonical", connectionId: "connection", accountId: "123", plan, dependencies, saved: { references: {}, record: null }, checkpoint: async () => { checkpoints++; return { ok: true, value: undefined }; } };
  expect(await deployCampaignPaused(required)).toMatchObject({ ok: true, value: { state: "paused", status: "acknowledged" } });
  expect(posts).toBe(3);
  calls.length = 0;
  expect(await deployCampaignPaused({ ...required, saved: { references: { campaign: "201" }, record: null } })).toMatchObject({ ok: true, value: { status: "unknown", references: { campaign: "201" } } });
  expect(calls.map(call => call.method)).toEqual(["GET"]);
  expect(posts).toBe(3);
  calls.length = 0;
  await deployCampaignPaused({ ...required, saved: { references: {}, record: { step: "campaign", phase: "dispatch" } } });
  expect(calls).toEqual([]); expect(posts).toBe(3);
  const before = checkpoints;
  expect(await deployCampaignPaused({ ...required, dependencies: { ...dependencies, configuration: { ...dependencies.configuration, connectionId: "foreign" } } })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(checkpoints).toBe(before); expect(calls).toEqual([]);
});

it.each([400, 500])("preserves Graph rejection details only for definite 4xx: %s", async status => {
  const f = fixture();
  f.input.dependencies = { ...f.input.dependencies, fetch: async () => Response.json({ error: { code: 100, error_subcode: 42, message: "synthetic-secret " + "x".repeat(400) } }, { status }) };
  // Use the new-image plan so the rejection occurs at its first POST.
  f.input.plan = { ...plan, ad: { kind: "create-ad", name: "Traffic", adsetId: { from: "adset" }, destinationUrl: plan.ad.destinationUrl,
    assetId: "asset", digest: imageDigest, pageId: "456", instagramUserId: "789", callToAction: "LEARN_MORE", message: "hello", link: plan.ad.destinationUrl } };
  f.input.assets = { readImage: async () => ({ ok: true, value: { bytes: imageBytes } }) };
  const result = await deployCampaignPaused(f.input);
  expect(result).toMatchObject({ ok: true, value: { status: "unknown", entityIds: [] } });
  if (status === 400) expect(result).toMatchObject({ value: { creation: "not_created", failedStep: "image", vendorError: { code: 100, subcode: 42, httpStatus: 400 } } });
  else expect(result.ok && result.value).not.toHaveProperty("vendorError");
  expect(JSON.stringify(result)).not.toContain("synthetic-secret");
});

const imageBytes = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
const imageDigest = createHash("sha256").update(imageBytes).digest("hex");
it("checks image digest before credentials/upload and never resumes saved image references", async () => {
  const f = fixture();
  f.input.assets = { readImage: async () => ({ ok: true, value: { bytes: imageBytes } }) };
  expect(await uploadAdImage({ job: f.input, assetId: "asset", digest: "0".repeat(64) })).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(f.counts()).toEqual({ posts: 0, credentials: 0 });
  expect(await deployCampaignPaused({ ...f.input, saved: { references: { image: "hash" }, record: null } })).toMatchObject({ value: { status: "unknown", entityIds: [] } });
  expect(f.calls).toEqual([]);
});
it("uploads multipart through guarded fetch and retains the returned image hash", async () => {
  const f = fixture();
  f.input.assets = { readImage: async () => ({ ok: true, value: { bytes: imageBytes } }) };
  f.input.dependencies = { ...f.input.dependencies, fetch: async (url, init) => {
    expect(String(url)).toBe("https://graph.facebook.com/v26.0/act_123/adimages");
    expect(init?.body).toBeInstanceOf(FormData); expect(init?.redirect).toBe("error");
    const file = (init?.body as FormData).get("filename") as File;
    expect(file.name).toBe("image.jpg"); expect(file.type).toBe("image/jpeg");
    return Response.json({ images: { image: { hash: "uploaded-hash" } } });
  } };
  expect(await uploadAdImage({ job: f.input, assetId: "asset", digest: imageDigest })).toEqual({ ok: true, value: "uploaded-hash" });
});

it("checkpoints image and creative before a PAUSED hierarchy; saved creative is read-only", async () => {
  const f = fixture(); const writes: { path: string; body: Record<string, string> }[] = [];
  const rows = new Map<string, object>();
  f.input.plan = { ...plan, ad: { kind: "create-ad", name: "Traffic", adsetId: { from: "adset" }, destinationUrl: plan.ad.destinationUrl,
    assetId: "asset", digest: imageDigest, pageId: "456", instagramUserId: "789", callToAction: "LEARN_MORE", message: "Hello", headline: "Headline", description: "Free shipping", link: plan.ad.destinationUrl } };
  f.input.assets = { readImage: async () => ({ ok: true, value: { bytes: imageBytes } }) };
  f.input.dependencies = { ...f.input.dependencies, fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (init?.method === "GET") return readFixtureResponse({ url: String(url), rows, options: {} });
    const body = init?.body instanceof FormData ? {} : Object.fromEntries(new URLSearchParams(String(init?.body)));
    writes.push({ path, body });
    if (path.endsWith("/adimages")) return Response.json({ images: { image: { hash: "hash" } } });
    return createFixtureResponse({ body, id: String(200 + writes.length), rows });
  } };
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: { status: "acknowledged", entityIds: ["203", "204", "205"], references: { image: "hash", creative: "202" } } });
  expect(writes.map(write => write.path.split("/").at(-1))).toEqual(["adimages", "adcreatives", "campaigns", "adsets", "ads"]);
  expect(JSON.parse(writes[1].body.object_story_spec)).toEqual({ page_id: "456", instagram_user_id: "789", link_data: { call_to_action: { type: "LEARN_MORE", value: { link: plan.ad.destinationUrl } }, image_hash: "hash", link: plan.ad.destinationUrl, message: "Hello", name: "Headline", description: "Free shipping" } });
  expect(writes.slice(2).every(write => write.body.status === "PAUSED")).toBe(true);
  expect(writes.map(write => write.body.name)).toEqual([undefined, "Traffic creative", "Traffic", "Traffic", "Traffic"]);
  expect(JSON.stringify(writes)).not.toContain("instagram_actor_id");
  expect(writes[2].body.is_adset_budget_sharing_enabled).toBe("false");
  expect(JSON.parse(writes[4].body.creative)).toEqual({ creative_id: "202" });
  expect(f.checkpoints).toHaveLength(10);
  await deployCampaignPaused({ ...f.input, saved: { references: { image: "hash", creative: "202" }, record: null } });
  expect(writes).toHaveLength(5);
});

it.each([
  { subcode: 1359188, fix: "Add a payment method in Meta Billing" },
  { subcode: 1885183, fix: "Confirm the app is Live in the App Dashboard" },
])("keeps leftover paused IDs and a plain fix for $subcode", async ({ subcode, fix }) => {
  const f = fixture();
  const fetch = f.input.dependencies.fetch;
  f.input.dependencies = { ...f.input.dependencies, fetch: async (url, init) => new URL(String(url)).pathname.endsWith("/ads")
    ? Response.json({ error: { code: 100, error_subcode: subcode, message: "RAW VENDOR" } }, { status: 400 }) : fetch(url, init) };
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: { status: "unknown", creation: "not_created", failedStep: "ad", entityIds: ["201", "202"],
    vendorError: { subcode, message: fix }, references: { campaign: "201", adset: "202" } } });
});

it.each([
  { objective: "OUTCOME_TRAFFIC", goal: "LINK_CLICKS", event: undefined },
  { objective: "OUTCOME_LEADS", goal: "OFFSITE_CONVERSIONS", event: "LEAD" },
  { objective: "OUTCOME_SALES", goal: "OFFSITE_CONVERSIONS", event: "PURCHASE" },
])("parses $objective through creation and matching scoped readback", async ({ objective, goal, event }) => {
  const f = fixture();
  const originalFetch = f.input.dependencies.fetch;
  f.input.dependencies = { ...f.input.dependencies, fetch: async (url, init) => new URL(String(url)).pathname.endsWith("/adspixels")
    ? Response.json({ data: [{ id: "111" }] }) : originalFetch(url, init) };
  const target = { pluginId: "meta-ads", connectionId: "connection", accountId: "123", dailyBudget: { minorUnits: 4321, currency: "USD" }, expectedExposure: { minorUnits: 10000, currency: "USD" }, options: { pixelId: "111" } };
  const translated = await translateCampaign({ context, dependencies: f.input.dependencies, target,
    campaign: { schemaVersion: 2, operationId: "launch", name: "Traffic", objective: objective === "OUTCOME_TRAFFIC" ? "traffic" : objective === "OUTCOME_LEADS" ? "leads" : "sales",
      targets: [target], schedule: { window: plan.adset.schedule, timezone: "UTC" }, audience: { countries: ["US"] }, ads: [{ creativeId: "creative", destinationUrl: plan.ad.destinationUrl }], creativeDigest: "a".repeat(64) },
    resolved: { accountId: "123", currency: "USD", currencyExponent: 2, timezone: "UTC", creativeId: "creative", creativeDigest: "a".repeat(64), vendorCreativeId: "987", ageMin: 18, ageMax: 65, specialAdCategories: [] },
  });
  if (!translated.ok) throw new Error("Expected translated objective fixture");
  f.input.plan = campaignDeploymentPlanSchema.parse({ ...translated.value, campaign: { ...translated.value.campaign, name: "Reviewed campaign", objective },
    adset: { ...translated.value.adset, name: "Reviewed audience" },
    ad: { ...plan.ad, name: "Reviewed ad" } });
  expect(await deployCampaignPaused(f.input)).toMatchObject({ value: { status: "acknowledged" } });
  const writes = f.calls.filter(call => call.method === "POST");
  expect(writes.map(call => call.body.name)).toEqual(["Reviewed campaign", "Reviewed audience", "Reviewed ad"]);
  expect(writes[0].body.objective).toBe(objective);
  expect(writes[1].body.optimization_goal).toBe(goal);
  if (event) {
    expect(JSON.parse(writes[1].body.promoted_object)).toEqual({ pixel_id: "111", custom_event_type: event });
    expect(f.calls.filter(call => call.method === "GET").some(call => new URL(call.url).searchParams.get("fields")?.includes("promoted_object"))).toBe(true);
  }
});
it.each([
  { objective: "OUTCOME_TRAFFIC", goal: "LINK_CLICKS", promotedObject: { pixel_id: "111", custom_event_type: "LEAD" } },
  { objective: "OUTCOME_LEADS", goal: "OFFSITE_CONVERSIONS", promotedObject: undefined },
  { objective: "OUTCOME_LEADS", goal: "LINK_CLICKS", promotedObject: { pixel_id: "111", custom_event_type: "LEAD" } },
  { objective: "OUTCOME_SALES", goal: "OFFSITE_CONVERSIONS", promotedObject: { pixel_id: "111", custom_event_type: "LEAD" } },
])("rejects incompatible objective/event plans before credentials and writes", async row => {
  const f = fixture();
  f.input.plan = { ...plan, campaign: { ...plan.campaign, objective: row.objective }, adset: { ...plan.adset, optimizationGoal: row.goal, promotedObject: row.promotedObject } };
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(f.counts()).toEqual({ posts: 0, credentials: 0 });
});

it("keeps promoted-object readback drift unknown", async () => {
  const f = fixture({ change: { promoted_object: { pixel_id: "999", custom_event_type: "PURCHASE" } } });
  f.input.plan = { ...plan, campaign: { ...plan.campaign, objective: "OUTCOME_SALES" }, adset: { ...plan.adset, optimizationGoal: "OFFSITE_CONVERSIONS", promotedObject: { pixel_id: "111", custom_event_type: "PURCHASE" } } };
  expect(await deployCampaignPaused(f.input)).toMatchObject({ value: { status: "unknown", entityIds: ["201", "202", "203"] } });
});

it.each([400, 500])("preserves certainty and paused IDs when the ad create is throttled at HTTP %s", async status => {
  const f = fixture();
  const fetch = f.input.dependencies.fetch;
  let attempts = 0;
  f.input.dependencies = { ...f.input.dependencies, fetch: async (url, init) => {
    if (init?.method === "POST" && new URL(String(url)).pathname.endsWith("/ads")) {
      attempts++;
      return Response.json({ error: { code: 613, message: "Wait synthetic-secret" } }, { status });
    }
    return fetch(url, init);
  } };
  const result = await deployCampaignPaused(f.input);
  expect(result).toMatchObject({ ok: true, value: { status: "unknown", entityIds: ["201", "202"], references: { campaign: "201", adset: "202" } } });
  if (!result.ok) throw new Error("Expected deployment receipt");
  if (status === 400) expect(result.value).toMatchObject({ creation: "not_created", failedStep: "ad", vendorError: { httpStatus: 400, code: 613, message: "Wait [redacted]" } });
  else {
    expect(result.value).not.toHaveProperty("creation");
    expect(result.value).not.toHaveProperty("vendorError");
  }
  expect(attempts).toBe(1);
  expect(JSON.stringify(result)).not.toContain("synthetic-secret");
});

const multiPlan = {
  campaign: plan.campaign, adset: plan.adset,
  ads: [plan.ad, { ...plan.ad, name: "Traffic B" }, { ...plan.ad, name: "Traffic C" }],
};

it("creates and reads each ad as paused under the same ad set", async () => {
  const f = fixture();
  f.input.plan = multiPlan;
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: {
    status: "acknowledged", entityIds: ["201", "202", "203", "204", "205"],
    ads: multiPlan.ads.map(({ name }, index) => ({ index, name, id: String(203 + index), status: "paused" })),
  } });
  const writes = f.calls.filter(call => call.method === "POST" && call.url.endsWith("/ads"));
  expect(writes.map(({ body }) => [body.name, body.adset_id, body.status])).toEqual(
    multiPlan.ads.map(({ name }) => [name, "202", "PAUSED"]));
  for (const id of ["203", "204", "205"]) {
    expect(f.calls.some(call => call.method === "GET" && new URL(call.url).pathname.endsWith("/" + id))).toBe(true);
  }
});

it("keeps readback of created ads and distinguishes an uncertain write from an unattempted ad", async () => {
  const f = fixture({ failPost: 4 });
  f.input.plan = multiPlan;
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: {
    state: "paused", status: "unknown", entityIds: ["201", "202", "203"],
    ads: [
      { index: 0, name: "Traffic", id: "203", status: "paused" },
      { index: 1, name: "Traffic B", status: "unknown" },
      { index: 2, name: "Traffic C", status: "not_created" },
    ],
  } });
  expect(f.counts().posts).toBe(4);
  expect(f.calls.filter(call => call.method === "POST").every(({ body }) => body.status === "PAUSED")).toBe(true);
});

it("sends a lifetime budget as lifetime_budget and reads it back", async () => {
  const f = fixture();
  const { dailyBudgetMinor: _daily, ...adset } = plan.adset;
  const result = await deployCampaignPaused({ ...f.input, plan: { ...plan, adset: { ...adset, lifetimeBudgetMinor: 9000 } } });
  expect(result).toMatchObject({ ok: true, value: { status: "acknowledged" } });
  expect(f.calls[2].body.lifetime_budget).toBe("9000"); expect(f.calls[2].body.daily_budget).toBeUndefined();
});

it.each([{ lifetimeBudgetMinor: 9000 }, { dailyBudgetMinor: undefined }])("refuses a plan without exactly one ad set budget: %j", change => {
  expect(campaignDeploymentPlanSchema.safeParse({ ...plan, adset: { ...plan.adset, ...change } }).success).toBe(false);
});

it("refuses a plan without an end time", () => {
  const schedule = { start: plan.adset.schedule.start };
  expect(campaignDeploymentPlanSchema.safeParse({ ...plan, adset: { ...plan.adset, schedule } }).success).toBe(false);
});

it.each([
  { labelled: true, status: "acknowledged" },
  { labelled: false, status: "unknown" },
])("labels a political creative and reads the label back: $labelled", async ({ labelled, status }) => {
  const f = fixture(); const writes: Record<string, string>[] = []; const rows = new Map<string, object>();
  f.input.plan = { ...plan, campaign: { ...plan.campaign, specialAdCategories: ["ISSUES_ELECTIONS_POLITICS"], specialAdCategoryCountry: ["US"] },
    ad: { kind: "create-ad", name: "Traffic", adsetId: { from: "adset" }, destinationUrl: plan.ad.destinationUrl,
      assetId: "asset", digest: imageDigest, pageId: "456", instagramUserId: "789", callToAction: "LEARN_MORE", message: "Hello", headline: "Headline", description: "Free shipping", link: plan.ad.destinationUrl } };
  f.input.assets = { readImage: async () => ({ ok: true, value: { bytes: imageBytes } }) };
  f.input.dependencies = { ...f.input.dependencies, fetch: async (url, init) => {
    if (init?.method === "GET") return readFixtureResponse({ url: String(url), rows, options: {} });
    const body = init?.body instanceof FormData ? {} : Object.fromEntries(new URLSearchParams(String(init?.body)));
    writes.push(body);
    if (new URL(String(url)).pathname.endsWith("/adimages")) return Response.json({ images: { image: { hash: "hash" } } });
    const stored: Record<string, string> = { ...body };
    if (!labelled) delete stored.authorization_category;
    return createFixtureResponse({ body: stored, id: String(200 + writes.length), rows });
  } };
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: { status } });
  expect(writes[1].authorization_category).toBe("POLITICAL");
  expect(JSON.parse(writes[2].special_ad_category_country)).toEqual(["US"]);
});
it("rejects a hand-written plan that declares a category without its targeting rules", () => {
  const declared = { ...plan, campaign: { ...plan.campaign, specialAdCategories: ["HOUSING"], specialAdCategoryCountry: ["US"] } };
  expect(campaignDeploymentPlanSchema.safeParse(declared).success).toBe(true);
  expect(campaignDeploymentPlanSchema.safeParse({ ...declared, adset: { ...plan.adset, targeting: { countries: ["US"], age_min: 25, age_max: 65 } } }).success).toBe(false);
  expect(campaignDeploymentPlanSchema.safeParse({ ...declared, adset: { ...plan.adset, targeting: { countries: ["DE"], age_min: 18, age_max: 65 } } }).success).toBe(false);
  expect(campaignDeploymentPlanSchema.safeParse({ ...plan, campaign: { ...plan.campaign, specialAdCategories: ["HOUSING"] } }).success).toBe(false);
});

/** Run the dry run against one synthetic Graph answer and record every POST that left. */
async function validated(required: { answer: () => Response }) {
  const f = fixture(); const posts: { path: string; body: string }[] = [];
  const read = f.input.dependencies.fetch;
  const fetch: typeof read = async (url, init) => {
    if ((init?.method ?? "GET") === "GET") return read(url, init);
    posts.push({ path: new URL(String(url)).pathname, body: String(init?.body) });
    return required.answer();
  };
  const call = { context, connection: { connectionId: "connection", accountId: "123" }, input: { operationId: "launch", plan } };
  const result = await createCapabilities({ ...f.input.dependencies, fetch })["campaign.validate.v1"](call);
  return { result, posts, checkpoints: f.checkpoints };
}
it("checks the campaign with one validate-only POST and says which levels it did not check", async () => {
  const { result, posts, checkpoints } = await validated({ answer: () => Response.json({ success: true }) });
  expect(result).toEqual({ ok: true, value: { status: "validated", validated: ["campaign"], notValidated: ["adset", "creative", "ad"] } });
  expect(posts).toEqual([{ path: "/v26.0/act_123/campaigns", body: new URLSearchParams({ name: "Traffic", objective: "OUTCOME_TRAFFIC", special_ad_categories: "[]",
    is_adset_budget_sharing_enabled: "false", status: "PAUSED", execution_options: '["validate_only"]' }).toString() }]);
  expect(checkpoints).toEqual([]);
});
it("never calls a check validated when Meta returns an object id", async () => {
  const { result, posts } = await validated({ answer: () => Response.json({ id: "201" }) });
  expect(result).toMatchObject({ ok: false, error: { code: "conflict", message: expect.stringContaining("201") } });
  // A campaign may exist: this must not be reported as a refusal that created nothing.
  expect(result).not.toHaveProperty("error.reason");
  expect(posts).toHaveLength(1);
});
it("reports a plan Meta rejects", async () => {
  const { result } = await validated({ answer: () => Response.json({ error: { message: "Bad objective", code: 100 } }, { status: 400 }) });
  expect(result).toMatchObject({ ok: false, error: { code: "invalid_input", reason: "platform_refused", message: "Bad objective" } });
});
it.each([
  ["is down", () => new Response(null, { status: 503 })],
  ["gives an unclear reply", () => Response.json({})],
  ["does not answer", () => { throw new Error("timeout"); }],
] as const)("stays unsupported, without retrying, when the check %s", async (_name, answer) => {
  const { result, posts } = await validated({ answer });
  expect(result).toEqual({ ok: true, value: { status: "unsupported", notValidated: ["campaign", "adset", "creative", "ad"] } });
  expect(posts).toHaveLength(1);
});


const nativeLeadForm = { formId: "789", pageId: "456", formName: "Request a quote" };
const nativeLeadPlan = {
  ...plan, nativeLeadForm, campaign: { ...plan.campaign, objective: "OUTCOME_LEADS" },
  adset: { ...plan.adset, optimizationGoal: "LEAD_GENERATION" },
};
const nativeCreative = { id: "987", account_id: "123", object_story_spec: { page_id: "456", link_data: {
  link: plan.ad.destinationUrl, call_to_action: { value: { lead_gen_form_id: "789" } },
} } };

function nativeJob({ creativeId = "987", pageId = "456", creativeFormId = "789" }: { creativeId?: string; pageId?: string; creativeFormId?: string } = {}) {
  const f = fixture();
  const reads: string[] = [];
  const originalFetch = f.input.dependencies.fetch;
  f.input.plan = nativeLeadPlan;
  f.input.dependencies = { ...f.input.dependencies, async fetch(url, init) {
    const id = new URL(String(url)).pathname.split("/").at(-1);
    if (id === "789") {
      reads.push(id);
      return Response.json({ id, page_id: pageId, name: nativeLeadForm.formName, status: "ACTIVE" });
    }
    if (id === "987") {
      reads.push(id);
      return Response.json({ ...nativeCreative, id: creativeId, object_story_spec: { ...nativeCreative.object_story_spec, link_data: {
        ...nativeCreative.object_story_spec.link_data, call_to_action: { value: { lead_gen_form_id: creativeFormId } },
      } } });
    }
    return originalFetch(url, init);
  } };
  return { ...f, reads };
}

it("creates a paused native form ad only after verifying its active form and creative", async () => {
  const f = nativeJob();
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: { status: "acknowledged", state: "paused" } });
  const [campaignWrite, groupWrite, adWrite] = f.calls.filter(call => call.method === "POST");
  expect(campaignWrite.body).toMatchObject({ status: "PAUSED", objective: "OUTCOME_LEADS" });
  expect(groupWrite.body).toMatchObject({ status: "PAUSED", destination_type: "ON_AD", optimization_goal: "LEAD_GENERATION" });
  expect(JSON.parse(groupWrite.body.promoted_object)).toEqual({ page_id: "456" });
  expect(adWrite.body).toMatchObject({ status: "PAUSED", creative: '{"creative_id":"987"}' });
  expect(f.reads).toContain("789");
});

it.each([{ creativeId: "555" }, { pageId: "555" }, { creativeFormId: "555" }])("refuses a differing form binding before writes: %j", async change => {
  const f = nativeJob(change);
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(f.counts().posts).toBe(0);
  expect(f.checkpoints).toEqual([]);
});

it.each([{ formId: "789", status: "acknowledged" }, { formId: "999", status: "unknown" }])(
"sends the native form in a new creative and checks its readback: $status", async ({ formId, status }) => {
  const f = fixture();
  const writes: Record<string, string>[] = [];
  const rows = new Map<string, object>();
  f.input.plan = { ...nativeLeadPlan, ad: { ...plan.ad, creativeId: undefined, assetId: "asset", digest: imageDigest,
    pageId: "456", instagramUserId: "567", callToAction: "SIGN_UP", message: "Request a quote", link: plan.ad.destinationUrl } };
  f.input.assets = { readImage: async () => ({ ok: true, value: { bytes: imageBytes } }) };
  f.input.dependencies = { ...f.input.dependencies, async fetch(url, init) {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/789")) return Response.json({ id: "789", page_id: "456", name: nativeLeadForm.formName, status: "ACTIVE" });
    if (path.endsWith("/202")) return Response.json({ ...nativeCreative, id: "202", object_story_spec: {
      ...nativeCreative.object_story_spec, link_data: { ...nativeCreative.object_story_spec.link_data,
        call_to_action: { value: { lead_gen_form_id: formId } } },
    } });
    if (init?.method === "GET") return readFixtureResponse({ url: String(url), rows, options: {} });
    const body = init?.body instanceof FormData ? {} : Object.fromEntries(new URLSearchParams(String(init?.body)));
    writes.push(body);
    if (path.endsWith("/adimages")) return Response.json({ images: { image: { hash: "hash" } } });
    return createFixtureResponse({ body, id: String(200 + writes.length), rows });
  } };
  expect(await deployCampaignPaused(f.input)).toMatchObject({ ok: true, value: { status, entityIds: ["203", "204", "205"] } });
  const story = JSON.parse(writes[1].object_story_spec);
  expect(story.link_data.call_to_action).toEqual({ type: "SIGN_UP", value: { link: plan.ad.destinationUrl, lead_gen_form_id: "789" } });
});
