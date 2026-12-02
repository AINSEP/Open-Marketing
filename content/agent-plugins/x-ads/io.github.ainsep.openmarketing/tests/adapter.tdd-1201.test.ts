import { expect, it } from "vitest";
import { deployCampaignPaused, readCampaignDeployment } from "../src/campaign-deployment.js";
import { translateCampaign } from "../src/campaign-translation.js";
import { deliverConversion, reconcileConversion } from "../src/capi.js";
import type { XCapiDependencies, XCapiRequest } from "../src/capi.js";
import { commandSchema, encodeCommand, readCommandSchema } from "../src/commands.js";
import { dailyCommandSchema, decodeActiveEntities, decodeDaily, decodeEntityPage, decodeReport } from "../src/reporting.js";
import { boundedJson, requestXAds } from "../src/transport.js";
import type { XDependencies } from "../src/transport.js";
import { accountAnalyticsPage, accountReport, context, deploymentFixture, deploymentRefs, fixture, now, pasted, translationInput } from "./fixtures.js";

const base = "https://ads-api.x.com/12/";
const invalidReport = { ok: false, error: { code: "protocol_mismatch", message: "X Ads analytics response invalid", retryable: false } };
function error(required: { code: string }) {
  return { ok: false, error: { code: required.code, message: `X Ads request failed (${required.code})`, retryable: false } };
}

it("round trips opaque X cursors as query data", () => {
  let seed = 313;
  for (const cursor of ["+?/%=&#", ...Array.from({ length: 24 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return `${seed}+/?next=%26&count=3`;
  })]) {
    const command = commandSchema.parse({ kind: "list_campaigns", count: 23, cursor });
    const request = encodeCommand({ command, accountId: "abc1" });
    const url = new URL(request.url);
    expect({ route: url.origin + url.pathname, method: request.method, query: [...url.searchParams] }).toEqual({
      route: base + "accounts/abc1/campaigns", method: "GET", query: [["count", "23"], ["cursor", cursor], ["with_draft", "true"]],
    });
  }
});

it("binds X ad-group filters to the line-item endpoint", () => {
  const command = readCommandSchema.parse({ kind: "capability_entities", resource: "ad_group", entityIds: ["line1", "line2"] });
  expect(encodeCommand({ command, accountId: "abc1" })).toEqual({
    url: base + "accounts/abc1/line_items?with_deleted=true&count=100&line_item_ids=line1%2Cline2", method: "GET",
  });
});

const accountMetrics = { command: accountReport, accountId: "abc1", currency: "JPY", retrievedAt: now };
it("preserves account impressions while leaving unsupported X totals null", () => {
  const input = accountAnalyticsPage();
  const wire = { ...input, data: [{ id: "abc1", id_data: [{ segment: null, metrics: { impressions: ["9007199254740991"], clicks: ["200"], billed_charge_local_micro: ["300"] } }] }] };
  expect(decodeReport({ ...accountMetrics, input: wire })).toEqual({ ok: true, value: {
    source: "x_ads_analytics", apiVersion: "12", accountId: "abc1", currency: "JPY", retrievedAt: now,
    window: accountReport.window, placement: "ALL_ON_TWITTER", entity: "ACCOUNT", availability: "reported",
    rows: [{ entityId: "abc1", impressions: Number.MAX_SAFE_INTEGER, clicks: null, spendMicros: null }],
  } });
});

it("rejects an X report with a different account echo", () => {
  const source = accountAnalyticsPage();
  const data = [{ id: "abc1", id_data: [{ segment: null, metrics: { impressions: ["321"] } }] }];
  expect(decodeReport({ ...accountMetrics, input: { ...source, data, request: { params: { ...source.request.params, account_id: "foreign" } } } })).toEqual(invalidReport);
});

it("keeps X daily null cells distinct from omitted metrics", () => {
  const window = { start: Date.UTC(2026, 9, 1), end: Date.UTC(2026, 9, 3) };
  const command = dailyCommandSchema.parse({ kind: "capability_daily", entity: "CAMPAIGN", entityIds: ["camp1"], window, placement: "SPOTLIGHT" });
  const input = { data_type: "stats", time_series_length: 2, request: { params: {
    account_id: "abc1", entity: "CAMPAIGN", entity_ids: ["camp1"], start_time: "2026-10-01T00:00:00.000Z", end_time: "2026-10-03T00:00:00.000Z",
    granularity: "DAY", placement: "SPOTLIGHT", metric_groups: ["ENGAGEMENT", "BILLING"],
  } }, data: [{ id: "camp1", id_data: [{ segment: null, metrics: { impressions: [null, "10"], billed_charge_local_micro: ["9007199254740993", null] } }] }] };
  expect(decodeDaily({ input, command, accountId: "abc1" })).toEqual({ ok: true, value: { kind: "daily", complete: true, rows: [
    { entityId: "camp1", index: 0, metrics: { impressions: "0", clicks: null, spend: "9007199254740993" } },
    { entityId: "camp1", index: 1, metrics: { impressions: "10", clicks: null, spend: "0" } },
  ] } });
});

it("preserves exact X JPY micros and rejects the next unsafe minor unit", () => {
  const max = Number(BigInt(Number.MAX_SAFE_INTEGER) / 1000000n);
  const original = translationInput();
  const resolved = { ...(original.resolved as Record<string, unknown>), currency: "JPY", currencyExponent: 0, unitCost: { currency: "JPY", minorUnits: 1 } };
  let seed = 433;
  const inputs = [1, max, ...Array.from({ length: 12 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed + 1;
  })];
  for (const minorUnits of inputs) {
    const translated = translateCampaign({ ...original, resolved, target: { ...original.target, dailyBudget: { currency: "JPY", minorUnits } } });
    expect(translated.ok && { currency: translated.value.currency, daily: translated.value.campaign.daily_budget_amount_local_micro,
      bid: translated.value.lineItem.bid_amount_local_micro }).toEqual({ currency: "JPY", daily: minorUnits * 1000000, bid: 1000000 });
  }
  expect(translateCampaign({ ...original, resolved, target: { ...original.target, dailyBudget: { currency: "JPY", minorUnits: max + 1 } } })).toEqual(error({ code: "invalid_input" }));
});

it("keeps X targeting with a contrary operator out of the recovered hierarchy", async () => {
  const ids = { campaigns: "camp1", line_items: "line1", targeting_criteria: "target1", promoted_tweets: "post1" };
  const f = deploymentFixture({ response({ url, method, data }) {
    const resource = url.pathname.split("/")[4] as keyof typeof ids;
    if (method !== "GET" || url.href !== base + `accounts/abc1/${resource}/${ids[resource]}`) return new Response(null, { status: 404 });
    if (resource === "targeting_criteria") return Response.json({ ...data, data: { ...(data.data as object), operator_type: "NEQ" } });
    return Response.json(data);
  } });
  const result = await readCampaignDeployment({ ...f, references: deploymentRefs });
  const value = result.ok && result.value;
  expect(value && { status: value.status, references: value.references, candidates: value.entityIds,
    verified: value.hierarchy.map(row => (row as { id: string }).id) }).toEqual({
    status: "unknown", references: deploymentRefs, candidates: ["camp1", "line1", "target1", "post1"], verified: ["camp1", "line1"],
  });
});

const conversion: XCapiRequest = {
  context: { scope: context.scope, serviceId: "measure", correlationId: "correlation", traceId: "trace" }, deliveryId: "fixture-delivery",
  event: { eventId: "stable-event", definitionId: "signup", subjectId: "fixture-contact", occurredAt: now - 1000, destination: "x-ads", purpose: "measurement",
    identifiers: { email: "a".repeat(64) }, identifierDigests: { email: "b".repeat(64) } },
  grant: { kind: "measurement", grantId: "fixture-grant", scope: context.scope, connectionId: "connection", accountId: "abc1", definitionIds: ["signup"],
    destination: "x-ads", purpose: "measurement", payloadSchema: "x-email-v1", payloadVersion: 1, expiresAt: now + 1, revoked: false },
};
const unknownDelivery = { ok: true, value: { status: "unknown" } };
function conversionConfiguration(required: { configuration: ReturnType<typeof fixture>["dependencies"]["configuration"] }): XCapiDependencies["configuration"] {
  return { ...required.configuration, destination: "x-ads", purpose: "measurement", payloadSchema: "x-email-v1", mode: "production-server",
    conversionRules: { signup: { accountId: "abc1", pixelId: "pixel1", eventId: "event1" } } };
}

it("keeps X reconciliation unknown until a fresh grant and refuses it at expiry", async () => {
  const f = fixture();
  let time = now;
  const dependencies: XCapiDependencies = { ...f.dependencies, configuration: conversionConfiguration(f.dependencies), clock: { now: () => time },
    authority: { async dispatch() { throw new Error("reconciliation has no dispatch"); } },
    credentials: { async access() { throw new Error("reconciliation has no custody"); } },
    fetch: async () => { throw new Error("reconciliation has no network"); },
  };
  expect(await reconcileConversion({ ...conversion, dependencies })).toEqual(unknownDelivery);
  time = conversion.grant.expiresAt;
  expect(await reconcileConversion({ ...conversion, dependencies })).toEqual(error({ code: "forbidden" }));
});

it("returns X conversion delivery unknown after the outbound deadline", async () => {
  const f = fixture();
  const deadline = new AbortController();
  const started = Promise.withResolvers<AbortSignal>();
  const dependencies: XCapiDependencies = { ...f.dependencies, configuration: conversionConfiguration(f.dependencies),
    authority: { async dispatch(input) {
      expect([input.deliveryId, input.grant.accountId, input.payload.conversions[0].conversion_id]).toEqual(["fixture-delivery", "abc1", "stable-event"]);
      return input.execute({ isCurrent: () => true });
    } },
    timeoutSignal({ timeoutMs }) {
      expect(timeoutMs).toBe(15000);
      return deadline.signal;
    },
    async fetch(url, init) {
      expect([String(url), init?.method]).toEqual([base + "measurement/conversions/pixel1", "POST"]);
      expect(JSON.parse(String(init?.body))).toEqual({ conversions: [{ conversion_time: new Date(conversion.event.occurredAt).toISOString(),
        event_id: "event1", conversion_id: "stable-event", identifiers: [{ hashed_email: "a".repeat(64) }] }] });
      const signal = init!.signal!;
      started.resolve(signal);
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("private response")), { once: true }));
    },
  };
  const result = deliverConversion({ ...conversion, dependencies });
  await started.promise;
  deadline.abort();
  expect(await result).toEqual(unknownDelivery);
});

const accountRequest = { url: base + "accounts?count=1", method: "GET" } as const;
function transport(required: { responses: Response[] }) {
  const f = fixture();
  const dependencies: XDependencies = { ...f.dependencies,
    async fetch(url, init) {
      expect([String(url), init?.method, init?.redirect]).toEqual([accountRequest.url, "GET", "error"]);
      return required.responses.shift() ?? new Response(null, { status: 500 });
    },
  };
  return { credential: pasted, request: accountRequest, isCurrent: () => true, dependencies };
}

it("prefers complete X account throttling and rejects partial account headers", async () => {
  const user = { "x-rate-limit-limit": "9", "x-rate-limit-remaining": "7", "x-rate-limit-reset": "100" };
  const account = { "x-account-rate-limit-limit": "30", "x-account-rate-limit-remaining": "0", "x-account-rate-limit-reset": "500" };
  const body = { data: [{ id: "abc1" }], next_cursor: null };
  const input = transport({ responses: [Response.json(body, { headers: { ...user, ...account } }),
    Response.json(body, { headers: { ...user, "x-account-rate-limit-limit": "30" } })] });
  expect(await requestXAds(input)).toEqual({ ok: true, value: { status: 200, body, rateLimit: { limit: 30, remaining: 0, resetAtSeconds: 500 } } });
  expect(await requestXAds(input)).toEqual({ ok: true, value: { status: 200, body, rateLimit: null } });
});

it("keeps X throttling errors redacted before a caller retries", async () => {
  const body = { data: [{ id: "abc1" }], next_cursor: null };
  const input = transport({ responses: [new Response("private X error", { status: 429 }), Response.json(body)] });
  expect(await requestXAds(input)).toEqual(error({ code: "limit_exceeded" }));
  expect(await requestXAds(input)).toEqual({ ok: true, value: { status: 200, body, rateLimit: null } });
});

it("enforces the X JSON input cap in bytes at the exact boundary", () => {
  const serialized = '"界"';
  expect(boundedJson({ serialized, maxBytes: 5 })).toEqual({ ok: true, value: "界" });
  expect(boundedJson({ serialized, maxBytes: 4 })).toEqual(error({ code: "limit_exceeded" }));
});

it("rejects X activity intervals whose end precedes their start", () => {
  const start = Date.UTC(2026, 9, 1);
  const end = Date.UTC(2026, 9, 2);
  const request = { params: { account_id: "abc1", entity: "CAMPAIGN", start_time: new Date(start).toISOString(), end_time: new Date(end).toISOString() } };
  const entity = { entity_id: "camp1", activity_start_time: "2026-10-01T02:00:00.000Z", activity_end_time: "2026-10-01T02:00:00.000Z", placements: ["ALL_ON_TWITTER"] };
  const args = { entity: "CAMPAIGN", accountId: "abc1", window: { start, end } };
  expect(decodeActiveEntities({ ...args, input: { request, data: [{ ...entity, activity_end_time: "2026-10-01T01:59:59.999Z" }] } })).toEqual(invalidReport);
  expect(decodeActiveEntities({ ...args, input: { request, data: [entity] } })).toEqual({ ok: true, value: { kind: "active", items: [entity] } });
});

it("leaves X launch unknown when the owning journal refuses the first dispatch", async () => {
  const f = deploymentFixture({ checkpointFault: ({ step, phase }) => step === "campaign" && phase === "dispatch" });
  expect(await deployCampaignPaused(f)).toEqual({ ok: true, value: { status: "unknown", references: {}, entityIds: [], hierarchy: [] } });
  expect(f.journal).toEqual([{ step: "campaign", phase: "dispatch", references: {} }]);
  expect(f.calls).toEqual([]);
});

it("rejects an unsolicited X ad outside the requested entity set", () => {
  const params = { account_id: "abc1" };
  const expected = { id: "post1", line_item_id: "line1" };
  const page = { request: { params }, data: [expected], next_cursor: "next+/=" };
  const args = { resource: "ad" as const, accountId: "abc1", requestedIds: ["post1"] };
  expect(decodeEntityPage({ ...args, input: { ...page, data: [expected, { id: "post2", line_item_id: "line1" }] } })).toEqual(invalidReport);
  expect(decodeEntityPage({ ...args, input: page })).toEqual({ ok: true, value: { kind: "entities", resource: "ad", items: [expected], cursor: "next+/=" } });
});
