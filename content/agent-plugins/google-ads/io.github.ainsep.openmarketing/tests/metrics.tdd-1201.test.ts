import assert from "node:assert/strict";
import { test } from "node:test";
import type { HaltStopRequest, MetricGrain, ReportMetricsInput } from "@open-marketing/contracts";
import { decimalMicros, decodeMetrics, integerText, metricsQuery, metricSearchRows } from "../src/metrics.ts";
import { createCapabilities, createReadCapabilities } from "../src/read-capabilities.ts";
import { fixtureBinding, fixtureContext } from "../src/fixture.ts";
import { success } from "../src/schema.ts";

const days = { start: "2026-03-07", end: "2026-03-09" };
const retrievedAt = Date.parse("2026-03-10T00:00:00Z");
const connection = { connectionId: fixtureBinding.connectionId, accountId: fixtureBinding.customerId };
const customer = { id: connection.accountId, currencyCode: fixtureBinding.currency, timeZone: fixtureBinding.timezone };
const row = {
  customer, segments: { date: "2026-03-08" }, campaign: { id: "201" }, adGroup: { id: "301" }, adGroupAd: { ad: { id: "401" } },
  metrics: { costMicros: "9007199254740993", clicks: 0, conversions: "1.0000015", conversionsValue: "1.0000025" },
};

test("queries each daily metric grain with its exact entity fields and the exclusive end date", () => {
  const shape = [
    ["account", "customer", ""], ["campaign", "campaign", "campaign.id, "],
    ["ad_group", "ad_group", "campaign.id, ad_group.id, "], ["ad", "ad_group_ad", "campaign.id, ad_group.id, ad_group_ad.ad.id, "],
  ] satisfies [MetricGrain, string, string][];
  for (const [grain, table, fields] of shape) {
    assert.equal(metricsQuery({ input: { grain, days } }),
      "SELECT customer.id, customer.currency_code, customer.time_zone, segments.date, " + fields
      + "metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value"
      + " FROM " + table + " WHERE segments.date >= '2026-03-07' AND segments.date < '2026-03-09' LIMIT 1001");
  }
});

test("retains the first thousand exact rows and marks sentinel and cursor pages incomplete", () => {
  const rows = Array.from({ length: 1001 }, (_, index) => ({ id: "row-" + index }));
  assert.deepEqual(metricSearchRows({ value: { results: rows } }), { ok: true, value: { rows: rows.slice(0, 1000), complete: false } });
  assert.deepEqual(metricSearchRows({ value: { results: rows.slice(0, 1000) } }), { ok: true, value: { rows: rows.slice(0, 1000), complete: true } });
  assert.deepEqual(metricSearchRows({ value: { results: rows.slice(0, 1), nextPageToken: "fixture-more" } }),
    { ok: true, value: { rows: [{ id: "row-0" }], complete: false } });
});

test("refuses a malformed Google pagination token rather than returning a complete empty page", () => {
  assert.deepEqual(metricSearchRows({ value: { results: [], nextPageToken: 123 } }), {
    ok: false, error: { code: "invalid_input", message: "Invalid Google search result", retryable: false },
  });
});

test("rounds seeded seventh decimal ties to even millionths and preserves omitted values", () => {
  let seed = 1201;
  for (let i = 0; i < 48; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const fraction = seed % 999999;
    const decimal = "3." + String(fraction).padStart(6, "0") + "5";
    assert.equal(decimalMicros({ value: decimal }), String(3000000 + fraction + fraction % 2));
  }
  assert.equal(decimalMicros({ value: undefined }), null);
  assert.equal(decimalMicros({ value: 3.0000015 }), undefined);
});

test("retains exact integer text and refuses lossy JSON numbers and noncanonical integers", () => {
  const high = "99999999999999999999999999999999999999";
  for (const [value, expected] of [
    [0, "0"], [Number.MAX_SAFE_INTEGER, "9007199254740991"], [high, high],
    [Number.MAX_SAFE_INTEGER + 1, undefined], ["0" + high, undefined], ["01", undefined],
    [1.5, undefined], [-1, undefined], [null, null],
  ] as const) assert.equal(integerText({ value }), expected);
});

test("decodes exact partial metrics and uses account-local midnight for complete freshness", () => {
  const input = { grain: "ad", days } satisfies ReportMetricsInput;
  const request = { rows: [row], binding: fixtureBinding, input, retrievedAt };
  const complete = decodeMetrics({ ...request, complete: true });
  assert.equal(complete.ok, true, JSON.stringify(complete));
  assert.deepEqual(complete.value.rows, [{
    day: "2026-03-08", entity: { grain: "ad", vendorCampaignId: "201", vendorAdGroupId: "301", vendorAdId: "401" },
    metrics: { spend: "9007199254740993", impressions: null, clicks: "0", vendorConversions: "1000002", vendorConversionValue: "1000002" },
  }]);
  assert.equal(complete.value.dataThrough, Date.parse("2026-03-09T07:00:00Z"));
  const partial = decodeMetrics({ ...request, complete: false });
  assert.equal(partial.ok, true, JSON.stringify(partial));
  assert.deepEqual(partial.value, { ...complete.value, dataThrough: 0, complete: false, freshness: "stale" });
});

test("refuses foreign timezone metadata even when account and amounts match", () => {
  const result = decodeMetrics({
    rows: [{ ...row, customer: { ...customer, timeZone: "UTC" } }],
    binding: fixtureBinding, input: { grain: "ad", days }, complete: true, retrievedAt,
  });
  assert.deepEqual(result, { ok: false, error: { code: "forbidden", message: "Google metric account metadata mismatch", retryable: false } });
});

const tagQuery = "SELECT customer.id, customer.remarketing_setting.google_global_site_tag FROM customer LIMIT 2";
const tagInput = { campaignKey: { pluginId: "google-ads", accountId: customer.id, vendorCampaignId: "201" }, destinationUrl: "https://example.test/roast" };
const snippet = '<script src="https://fixture.test/tag.js"></script>';
function tagRow({ googleGlobalSiteTag }: { googleGlobalSiteTag: string }) {
  return success({ value: { results: [{ customer: { id: customer.id, remarketingSetting: { googleGlobalSiteTag } } }] } });
}

test("rejects an oversized tracking output and returns a valid tag on the next read", async () => {
  let first = true;
  const reads = createReadCapabilities({ binding: fixtureBinding, clock: { now: () => retrievedAt }, transport: {
    async request(input) {
      assert.deepEqual(input, { method: "search", context: fixtureContext, operationId: fixtureContext.correlationId, body: { query: tagQuery } });
      if (first) { first = false; return tagRow({ googleGlobalSiteTag: "x".repeat(32769) }); }
      return tagRow({ googleGlobalSiteTag: snippet });
    },
  } });
  const call = { context: fixtureContext, connection, input: tagInput };
  assert.deepEqual(await reads["tracking.tag.v1"](call), { ok: false, error: {
    code: "invalid_input", message: "Invalid Google read output", retryable: false,
  } });
  assert.deepEqual(await reads["tracking.tag.v1"](call), { ok: true, value: {
    snippet, campaignUrlTemplate: "{lpurl}?utm_source=google-ads&utm_medium=paid&om_a=1234567890&utm_id={campaignid}",
  } });
});

test("report read refuses a row outside its returning window even when it fits the full requested range", async () => {
  const accountQuery = "SELECT customer.id, customer.currency_code, customer.time_zone FROM customer LIMIT 2";
  const query = "SELECT customer.id, customer.currency_code, customer.time_zone, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM customer WHERE segments.date >= '2026-03-01' AND segments.date < '2026-03-31' LIMIT 1001";
  const reads = createReadCapabilities({ binding: fixtureBinding, clock: { now: () => retrievedAt }, transport: {
    async request(input) {
      assert.equal(input.method, "search");
      if (input.body.query === accountQuery) return success({ value: { results: [{ customer }] } });
      assert.equal(input.body.query, query);
      return success({ value: { results: [{ ...row, segments: { date: "2026-03-31" } }] } });
    },
  } });
  assert.deepEqual(await reads["report.metrics.v1"]({ context: fixtureContext, connection,
    input: { grain: "account", days: { start: "2026-03-01", end: "2026-04-01" } },
  }), { ok: false, error: { code: "invalid_input", message: "Google row outside requested window", retryable: false } });
});

test("a caller timeout discards a late tag response and a changed destination works on a fresh read", async () => {
  let resume!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const barrier = new Promise<void>(resolve => { resume = resolve; });
  let first = true;
  const reads = createReadCapabilities({ binding: fixtureBinding, clock: { now: () => retrievedAt }, transport: {
    async request(input) {
      assert.deepEqual(input.body, { query: tagQuery });
      if (first) { first = false; entered(); await barrier; }
      return tagRow({ googleGlobalSiteTag: snippet });
    },
  } });
  const controller = new AbortController();
  const call = { context: fixtureContext, connection, input: tagInput };
  const pending = reads["tracking.tag.v1"](call, { signal: controller.signal });
  assert.equal(await Promise.race([started.then(() => "waiting"), pending.then(() => "finished")]), "waiting");
  controller.abort(new DOMException("Synthetic deadline", "TimeoutError"));
  resume();
  assert.deepEqual(await pending, { ok: false, error: { code: "cancelled", message: "Google read cancelled", retryable: false } });
  const retry = { ...call, input: { ...tagInput, destinationUrl: "https://example.test/changed?utm_source=old#details" } };
  assert.deepEqual(await reads["tracking.tag.v1"](retry), { ok: true, value: {
    snippet, campaignUrlTemplate: "https://example.test/changed?utm_source=google-ads&utm_medium=paid&om_a=1234567890&utm_id={campaignid}#details",
  } });
});

test("reports the Google halt as unknown when readback leaves a requested campaign enabled", async () => {
  const request: HaltStopRequest = {
    scope: fixtureBinding.scope, connectionId: connection.connectionId, adAccountId: connection.accountId,
    entityIds: ["201", "402"], action: "pause", haltId: "fixture-halt", haltEpoch: retrievedAt,
    operationId: "fixture-stop", pluginDigest: fixtureBinding.pluginDigest, bindingId: "google-ads.stop.v1",
    argumentsDigest: "c".repeat(64),
  };
  const baseUrl = "https://googleads.googleapis.com/v26/customers/" + connection.accountId + "/googleAds:";
  let paused = false;
  const reads = createCapabilities({
    configuration: { scope: fixtureBinding.scope, ...connection, pluginDigest: fixtureBinding.pluginDigest, settings: {} },
    clock: { now: () => retrievedAt }, observer: { observe() {} },
    credentials: { async access(input) {
      assert.deepEqual(input, connection);
      return { ok: true, value: { accessToken: "synthetic-google-token", secrets: { developerToken: "a".repeat(22) } } };
    } },
    async wait() { throw new Error("No pacing requested"); },
    async fetch(url, init) {
      assert.equal(init?.method, "POST");
      const requestBody = JSON.parse(String(init.body));
      if (String(url) === baseUrl + "mutate") {
        assert.deepEqual(requestBody, { partialFailure: false, validateOnly: false, mutateOperations: request.entityIds.map(id => ({
          campaignOperation: { update: { resourceName: "customers/1234567890/campaigns/" + id, status: "PAUSED" }, updateMask: "status" },
        })) });
        return Response.json({ mutateOperationResponses: [{}, {}] });
      }
      assert.equal(String(url), baseUrl + "search");
      assert.deepEqual(requestBody, { query: "SELECT campaign.id, campaign.status FROM campaign WHERE campaign.id IN (201,402)" });
      return Response.json({ results: [{ campaign: { id: "201", status: "PAUSED" } },
        { campaign: { id: "402", status: paused ? "PAUSED" : "ENABLED" } }] });
    },
  });
  const halt = reads["campaign.halt-stop.v1"];
  const call = { context: fixtureContext, connection, input: request };
  assert.deepEqual(await halt(call), { ok: true, value: { status: "unknown", entityIds: request.entityIds } });
  paused = true;
  assert.deepEqual(await halt({ ...call, input: { ...request, operationId: "explicit-second-stop" } }),
    { ok: true, value: { status: "acknowledged", entityIds: request.entityIds } });
});
