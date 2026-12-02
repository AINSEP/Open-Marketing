import { expect, it } from "vitest";
import { deployCampaignPaused, readCampaignDeployment } from "../src/campaign-deployment.js";
import { translateCampaign } from "../src/campaign-translation.js";
import { commandSchema } from "../src/commands.js";
import type { LineAdsCredentialPort, LineAdsDependencies } from "../src/ports.js";
import { decodeCampaignStatus, decodeMetricsCsv, decodePage } from "../src/reporting.js";
import { boundedInput, createLineAdsAdapter } from "../src/transport.js";
import { accountPage, bundle, campaignPage, deploymentFixture, fixture, invocation, now, pausedPlan, report, reportPage, statusPage } from "./fixtures.js";

const base = "https://ads.line.me/api/v3/";
const mismatch = { ok: false, error: { code: "protocol_mismatch", message: "LINE response invalid", retryable: false } };
function error(required: { code: string }) {
  return { ok: false, error: { code: required.code, message: "LINE request " + required.code, retryable: false } };
}

it("refuses LINE Management deploy and recovery while regional evidence is parked", async () => {
  const f = deploymentFixture();
  const expected = error({ code: "unavailable" });
  expect(await deployCampaignPaused(f.input)).toEqual(expected);
  expect(await readCampaignDeployment({ ...f.input, references: { campaign: "456", adgroup: "789", ad: "987" } })).toEqual(expected);
  expect(f.calls).toEqual([]);
  expect(f.journal).toEqual([]);
});

function translation(required: { country: "TW" | "TH"; start: number }) {
  const timezone = required.country === "TW" ? "Asia/Taipei" : "Asia/Bangkok";
  const currency = required.country === "TW" ? "TWD" : "THB";
  const campaign = { name: "Traffic", objective: "traffic", schedule: { timezone, window: { start: required.start, end: required.start + 86400000 } },
    audience: { countries: [required.country] }, creativeIds: ["image"], creativeDigest: "a".repeat(64) };
  const target = { accountId: "123", dailyBudget: { minorUnits: 12345, currency } };
  const resolved = { ...pausedPlan.metadata, country: required.country, timezone, currency, bid: { minorUnits: 25, currency },
    creative: pausedPlan.ad.creative, generatedByAi: false };
  return { campaign, target, resolved };
}

it("preserves LINE local offsets across Taiwan and Thailand date rollover", () => {
  let seed = 379;
  const baseTime = Date.parse("2026-10-24T17:00:00Z");
  const times = [baseTime, ...Array.from({ length: 12 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return baseTime + (seed % 1800) * 1000;
  })];
  for (const { country, suffix } of [{ country: "TW", suffix: "+08:00" }, { country: "TH", suffix: "+07:00" }] as const) {
    for (const start of times) {
      const result = translateCampaign(translation({ country, start }));
      const row = result.ok && result.value.campaign;
      expect(row && [Date.parse(row.startDate), row.startDate.slice(-6), Date.parse(row.endDate), row.endDate.slice(-6)]).toEqual([
        start, suffix, start + 86400000, suffix,
      ]);
    }
  }
});

it("refuses a LINE bid denominated in another currency", () => {
  const input = translation({ country: "TW", start: Date.parse("2026-10-25T00:00:00Z") });
  expect(translateCampaign({ ...input, resolved: { ...input.resolved, bid: { minorUnits: 25, currency: "THB" } } })).toEqual(error({ code: "conflict" }));
  expect(translateCampaign(input)).toEqual({ ok: true, value: pausedPlan });
});

it("uses account-free LINE custody to discover only its authenticated group", async () => {
  const f = fixture();
  const caller = new AbortController();
  f.binding.accountId = null;
  const credentials: LineAdsCredentialPort = { async access(input, options) {
    expect({ input, signal: options?.signal }).toEqual({ input: { accountId: null, connectionId: "connection" }, signal: caller.signal });
    return { ok: true, value: { accessToken: JSON.stringify({ ...bundle, groupId: "fixture-group" }) } };
  } };
  const adapter = createLineAdsAdapter({ ...f.dependencies, credentials, async fetch(url, init) {
    expect([String(url), init?.method, init?.redirect]).toEqual([base + "groups/fixture-group/adaccounts?page=1&size=100", "GET", "error"]);
    return Response.json(accountPage);
  } });
  const output = await adapter.invoke(invocation({ command: { kind: "list_accounts" } }), { signal: caller.signal });
  expect(output).toEqual({ ok: true, value: { operationId: "operation", status: "succeeded", observedState: "unknown", data: {
    items: [{ ...accountPage.datas[0], id: "123" }], paging: accountPage.paging, nextPage: null, pageLimitReached: false,
  } } });
});

it("rejects LINE report rows whose currency disagrees with the binding", () => {
  const f = fixture();
  const args = { command: commandSchema.parse(report), configuration: f.binding, retrievedAt: now };
  const row = reportPage.datas[0];
  const foreign = { ...reportPage, datas: [{ ...row, statistics: { ...row.statistics, currency: "USD" } }] };
  expect(decodePage({ ...args, input: foreign })).toEqual(mismatch);
  expect(decodePage({ ...args, input: reportPage })).toEqual({ ok: true, value: {
    source: "line_ads_online_campaign", apiVersion: "v3", accountId: "123", currency: "JPY", timezone: "Asia/Tokyo", retrievedAt: now,
    vendorDateRange: { since: "2026-10-20", until: "2026-10-21" }, availability: "reported", coverage: "page_only",
    rows: [{ campaignId: "456", cost: 12.75, impressions: 345, clicks: 7, conversions: null }], paging: reportPage.paging, nextPage: null, pageLimitReached: false,
  } });
});

it("reports LINE pagination truncation at the last allowed page", () => {
  const f = fixture();
  const command = commandSchema.parse({ kind: "list_campaigns", page: 10000, size: 1 });
  const paging = { page: 10000, size: 1, totalElements: 10001 };
  const input = { ...campaignPage, paging };
  expect(decodePage({ input, command, configuration: f.binding, retrievedAt: now })).toEqual({ ok: true, value: {
    items: [{ ...campaignPage.datas[0], id: "456" }], paging, nextPage: null, pageLimitReached: true,
  } });
});

it("projects LINE CSV lineage and preserves missing versus zero metrics", () => {
  const result = decodeMetricsCsv({
    text: '\uFEFFDay,Campaign ID,Ad group ID,Ad ID,Name,Impressions,Clicks\r\n2026-10-20,456,789,987,"One, Two",9007199254740993,\r\n2026-10-21,456,789,987,"One, Two",0,4\r\n',
    input: { grain: "ad", days: { start: "2026-10-20", end: "2026-10-22" } }, connection: { connectionId: "connection", accountId: "123" },
    currency: "TWD", timezone: "Asia/Taipei", retrievedAt: now,
  });
  const entity = { grain: "ad", vendorCampaignId: "456", vendorAdGroupId: "789", vendorAdId: "987" };
  expect(result.ok && result.value.rows).toEqual([
    { day: "2026-10-20", entity, metrics: { impressions: "9007199254740993", clicks: null, spend: null } },
    { day: "2026-10-21", entity, metrics: { impressions: "0", clicks: "4", spend: null } },
  ]);
});

it("reports unknown LINE campaigns in the original request order", () => {
  expect(decodeCampaignStatus({ input: statusPage, ids: ["457", "458", "456"], observedAt: now })).toEqual({ ok: true, value: {
    observedAt: now, complete: false, campaigns: [
      { vendorCampaignId: "457", status: "ended", disapprovalDescriptions: [] },
      { vendorCampaignId: "458", status: "unknown", disapprovalDescriptions: [] },
      { vendorCampaignId: "456", status: "disapproved", disapprovalDescriptions: ["CREATIVE_REVIEW_NOT_APPROVED: Ad not approved"] },
    ],
  } });
});

const successfulCampaign = { status: "succeeded", observedState: "unknown", data: {
  items: [{ ...campaignPage.datas[0], id: "456" }], paging: campaignPage.paging, nextPage: null, pageLimitReached: false,
} };

it("rejects a LINE account rebind while credentials are in flight", async () => {
  const f = fixture();
  const started = Promise.withResolvers<string | null>();
  const custody = Promise.withResolvers<void>();
  const credentials: LineAdsCredentialPort = { async access(input) {
    if (input.accountId === "123") { started.resolve(input.accountId); await custody.promise; }
    else expect(input).toEqual({ accountId: "124", connectionId: "connection" });
    return { ok: true, value: { accessToken: JSON.stringify(bundle) } };
  } };
  const adapter = createLineAdsAdapter({ ...f.dependencies, credentials, async fetch(url, init) {
    expect([String(url), init?.method]).toEqual([base + "adaccounts/124/campaigns?page=1&size=100", "GET"]);
    return Response.json(campaignPage);
  } });
  const first = adapter.invoke(invocation());
  expect(await started.promise).toBe("123");
  f.binding.accountId = "124";
  custody.resolve();
  expect(await first).toEqual(error({ code: "forbidden" }));
  expect(await adapter.invoke({ ...invocation(), operationId: "rebound" })).toEqual({ ok: true, value: { ...successfulCampaign, operationId: "rebound" } });
});

it("treats the LINE request deadline as unavailable", async () => {
  const f = fixture();
  const deadline = new AbortController();
  const started = Promise.withResolvers<AbortSignal>();
  const dependencies: LineAdsDependencies = { ...f.dependencies,
    createDeadline({ timeoutMs }) {
      expect(timeoutMs).toBe(15000);
      return deadline.signal;
    },
    async fetch(url, init) {
      expect([String(url), init?.method]).toEqual([base + "adaccounts/123/campaigns?page=1&size=100", "GET"]);
      const signal = init!.signal!;
      started.resolve(signal);
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("private timeout")), { once: true }));
    },
  };
  const pending = createLineAdsAdapter(dependencies).invoke(invocation());
  const signal = await started.promise;
  deadline.abort();
  expect(signal.aborted).toBe(true);
  expect(await pending).toEqual(error({ code: "unavailable" }));
});

it("maps LINE throttling before an explicit fresh request succeeds", async () => {
  const f = fixture();
  let response = new Response("private provider error", { status: 429 });
  const adapter = createLineAdsAdapter({ ...f.dependencies, async fetch(url, init) {
    expect([String(url), init?.method]).toEqual([base + "adaccounts/123/campaigns?page=1&size=100", "GET"]);
    return response;
  } });
  expect(await adapter.invoke(invocation())).toEqual(error({ code: "limit_exceeded" }));
  response = Response.json(campaignPage);
  expect(await adapter.invoke(invocation())).toEqual({ ok: true, value: { ...successfulCampaign, operationId: "operation" } });
});

// LINE accepts malformed UTF-8 in campaign names by silently substituting replacement characters.
it.fails("rejects invalid UTF-8 in LINE campaign JSON", async () => {
  const f = fixture();
  const before = Buffer.from('{"datas":[{"id":456,"name":"');
  const after = Buffer.from('","configuredStatus":"PAUSED"}],"paging":{"page":1,"size":100,"totalElements":1}}');
  const adapter = createLineAdsAdapter({ ...f.dependencies, async fetch(url, init) {
    if (String(url) !== base + "adaccounts/123/campaigns?page=1&size=100" || init?.method !== "GET") return new Response(null, { status: 404 });
    return new Response(Buffer.concat([before, Buffer.from([0xff]), after]));
  } });
  expect(await adapter.invoke(invocation())).toEqual(error({ code: "protocol_mismatch" }));
});

// LINE treats inherited Object properties as recognized campaign rejection reasons.
it.fails("keeps unknown LINE reason codes from becoming disapprovals", () => {
  const input = { datas: [{ id: 456, configuredStatus: "ACTIVE", deliveryStatus: "ACTIVE", deliveryStatusReasons: [{ code: "toString" }] }],
    paging: { page: 1, size: 100, totalElements: 1 } };
  expect(decodeCampaignStatus({ input, ids: ["456"], observedAt: now })).toEqual({ ok: true, value: {
    observedAt: now, complete: false, campaigns: [{ vendorCampaignId: "456", status: "unknown", disapprovalDescriptions: [] }],
  } });
});

it("keeps LINE bounded JSON independent of later caller changes", () => {
  const comment = "界".repeat(21840) + "abcd";
  const input = { comment };
  expect(Buffer.byteLength(JSON.stringify(input))).toBe(65538);
  input.comment = comment.slice(0, -2);
  const frozen = boundedInput({ input });
  input.comment += "x";
  expect(frozen).toEqual({ ok: true, value: { comment: comment.slice(0, -2) } });
  expect(boundedInput({ input })).toEqual(error({ code: "limit_exceeded" }));
});
