import { expect, it } from "vitest";
import { deployCampaignPaused } from "../src/campaign-deployment.js";
import { translateCampaign } from "../src/campaign-translation.js";
import { commandSchema, encodeCommand } from "../src/commands.js";
import { decodeDailyMetrics, decodeEntities, decodeReport, projectCampaignStatus } from "../src/reporting.js";
import { createNaverAdsAdapter, readBody } from "../src/transport.js";
import type { NaverDependencies } from "../src/transport.js";
import { ad, campaign, context, dailyPage, fixture, group, invocation, now, reportCommand, reportPage } from "./fixtures.js";

const reportError = { ok: false, error: { code: "protocol_mismatch", message: "Naver stats response invalid", retryable: false } };
const launchHold = { ok: false, error: { code: "not_implemented",
  message: "Naver paused launch unavailable: verify OM end-date mapping, paused TEXT_45 creation and server binding", retryable: false } };
function error(required: { code: string }) {
  return { ok: false, error: { code: required.code, message: "Naver read failed", retryable: false } };
}

it("preserves explicit Naver NEXT cursor across campaign requests", () => {
  let seed = 557;
  for (const pageSize of [1, 100, ...Array.from({ length: 16 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % 100 + 1;
  })]) {
    const cursor = `cmp-fixture-${pageSize}`;
    const encoded = encodeCommand({ command: commandSchema.parse({ kind: "list_campaigns", cursor, pageSize }) });
    expect([encoded.path, [...encoded.query]]).toEqual(["/ncc/campaigns", [["recordSize", String(pageSize)], ["selector", "NEXT"], ["baseSearchId", cursor]]]);
  }
  const fresh = encodeCommand({ command: commandSchema.parse({ kind: "list_campaigns" }) });
  expect(fresh.query.toString()).toBe("recordSize=100&selector=NEXT");
});

it("prepares the fixed Naver all-days statistic fields and KST range", () => {
  const request = encodeCommand({ command: reportCommand });
  expect([request.path, Object.fromEntries(request.query)]).toEqual(["/stats", {
    ids: "cmp-fixture-1", fields: '["impCnt","clkCnt","salesAmt"]', timeRange: '{"since":"2026-10-01","until":"2026-10-24"}', timeIncrement: "allDays",
  }]);
});

it("accepts exactly 31 inclusive Naver days across a month boundary", () => {
  const input = { ...reportCommand, since: "2024-02-29", until: "2024-03-30" };
  expect(commandSchema.parse(input)).toEqual(input);
  expect(commandSchema.safeParse({ ...input, until: "2024-03-31" }).success).toBe(false);
  expect(commandSchema.safeParse({ ...input, until: "2024-02-28" }).success).toBe(false);
});

it("refuses Naver launch translation despite caller-supplied schedule evidence", () => {
  const input = { campaign: { name: campaign.name, objective: "traffic", schedule: { timezone: "Asia/Seoul", window: { start: now, end: now + 86400000 } },
    audience: { countries: ["KR"], searchTerms: ["fixture"] }, creativeIds: ["fixture-creative"], creativeDigest: "b".repeat(64) },
  target: { accountId: "222", dailyBudget: { currency: "KRW", minorUnits: 700 } }, resolved: { pausedCreationVerified: true, endDateMappingVerified: true } };
  expect(translateCampaign(input)).toEqual(launchHold);
});

it("refuses parked Naver creation on retry after cancellation", async () => {
  const f = fixture();
  const dependencies = { ...f.dependencies, configuration: f.configuration,
    credentials: { async access() { throw new Error("parked creation has no custody"); } },
    fetch: async () => { throw new Error("parked creation has no network"); },
  };
  const input = { context, operationId: "parked-naver", plan: { userLock: true }, dependencies,
    async checkpoint() { throw new Error("parked creation has no checkpoint"); } };
  expect(await deployCampaignPaused(input, { signal: AbortSignal.abort() })).toEqual({ ok: false,
    error: { code: "cancelled", message: "Naver deployment readback failed", retryable: false } });
  expect(await deployCampaignPaused({ ...input, operationId: "parked-naver-repeat" })).toEqual(launchHold);
});

it("refuses a foreign Naver summary before returning valid KRW totals", () => {
  const args = { accountId: "222", retrievedAt: now, command: reportCommand };
  const source = reportPage.data[0];
  const exact = { ...source, impCnt: String(source.impCnt), clkCnt: String(source.clkCnt), salesAmt: String(source.salesAmt) };
  expect(decodeReport({ ...args, input: { data: [{ ...exact, id: "cmp-foreign" }] } })).toEqual(reportError);
  expect(decodeReport({ ...args, input: { data: [exact] } })).toEqual({ ok: true, value: {
    source: "naver_search_ads_stats", accountId: "222", currency: "KRW", timezone: "Asia/Seoul", vatIncluded: true,
    since: "2026-10-01", until: "2026-10-24", retrievedAt: now, availability: "reported",
    rows: [{ campaignId: "cmp-fixture-1", impressions: 120, clicks: 4, spend: 3300 }],
  } });
});

const campaignEntity = { grain: "campaign", vendorCampaignId: campaign.nccCampaignId } as const;
const campaignObservation = { entity: campaignEntity, id: campaign.nccCampaignId, wire: { ...campaign, customerId: "222" } };

it("preserves exact Naver daily micros and explicit nulls", () => {
  const days = { start: "2026-10-01", end: "2026-10-03" };
  expect(decodeDailyMetrics({ input: dailyPage, observation: campaignObservation, days })).toEqual({ ok: true, value: [{
    day: "2026-10-01", entity: campaignEntity, metrics: { spend: "9007199254740993000000", impressions: "0", clicks: null, vendorConversions: "2000000" },
  }] });
});

it("rejects Naver ad observations assigned to a different ad group", () => {
  const parent = { ...campaignEntity, grain: "ad_group" as const, vendorAdGroupId: group.nccAdgroupId };
  const args = { parent, grain: "ad" as const, accountId: "222" };
  const foreign = { ...ad, nccAdId: "nad-foreign", nccAdgroupId: "grp-foreign" };
  expect(decodeEntities({ ...args, input: [ad, foreign] })).toEqual(reportError);
  expect(decodeEntities({ ...args, input: [ad] })).toEqual({ ok: true, value: [{
    id: ad.nccAdId, wire: { ...ad, customerId: "222" }, entity: { ...parent, grain: "ad", vendorAdId: ad.nccAdId },
  }] });
});

it("projects eligible Naver delivery as unknown until review evidence is complete", () => {
  const parent = { ...campaignEntity, grain: "ad_group" as const, vendorAdGroupId: group.nccAdgroupId };
  const children = [{ id: ad.nccAdId, entity: { ...parent, grain: "ad" as const, vendorAdId: ad.nccAdId },
    wire: { customerId: "222", status: "ELIGIBLE", inspectStatus: "APPROVED" } }];
  const observed = { ...campaignObservation, wire: { ...campaignObservation.wire, status: "ELIGIBLE", userLock: false } };
  const args = { campaign: observed, children };
  const expected = { vendorCampaignId: campaign.nccCampaignId, disapprovalDescriptions: [] };
  expect(projectCampaignStatus({ ...args, complete: false })).toEqual({ ...expected, status: "unknown" });
  expect(projectCampaignStatus({ ...args, complete: true })).toEqual({ ...expected, status: "active" });
});

it("preserves selected Naver numeric tokens before JSON rounding", async () => {
  const body = '{"salesAmt":9007199254740993,"impCnt":1.00000000000000000001,"other":17}';
  expect(await readBody({ response: new Response(body) }, { numericTextKeys: ["salesAmt", "impCnt"] })).toEqual({
    ok: true, value: { salesAmt: "9007199254740993", impCnt: "1.00000000000000000001", other: 17 },
  });
  expect(await readBody({ response: new Response('{"other":17}') })).toEqual({ ok: true, value: { other: 17 } });
});

it("returns Naver throttling before a fresh signed read succeeds", async () => {
  const f = fixture();
  let response = new Response("private throttle diagnostic", { status: 429 });
  const dependencies: NaverDependencies = { ...f.dependencies, async fetch(url, init) {
    expect([String(url), init?.method, new Headers(init?.headers).get("X-Customer")]).toEqual([
      "https://api.searchad.naver.com/ncc/campaigns?recordSize=100&selector=NEXT", "GET", "222",
    ]);
    return response;
  } };
  const adapter = createNaverAdsAdapter(dependencies);
  expect(await adapter.invoke(invocation())).toEqual(error({ code: "limit_exceeded" }));
  response = Response.json([campaign]);
  expect(await adapter.invoke(invocation())).toEqual({ ok: true, value: { operationId: "operation", status: "succeeded", data: {
    items: [{ ...campaign, customerId: "222" }], nextCursor: null,
  } } });
});

it("keeps a Naver caller-aborted fetch distinct from a network failure", async () => {
  const f = fixture();
  const caller = new AbortController();
  const started = Promise.withResolvers<AbortSignal>();
  const adapter = createNaverAdsAdapter({ ...f.dependencies, async fetch(url, init) {
    expect([String(url), init?.method]).toEqual(["https://api.searchad.naver.com/ncc/campaigns?recordSize=100&selector=NEXT", "GET"]);
    const signal = init!.signal!;
    started.resolve(signal);
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  } });
  const pending = adapter.invoke(invocation(), { signal: caller.signal });
  await started.promise;
  caller.abort();
  expect(await pending).toEqual(error({ code: "cancelled" }));
});
