import { describe, expect, it, vi } from "vitest";
import type { MetricBatch, Outcome, PluginCapability } from "@open-marketing/contracts";
import { createFakeClock } from "@open-marketing/om-clock";
import { campaignResults, createMemoryMetricsRepo, syncMetrics } from "../index.js";
import type { MetricSyncRequest } from "../index.js";
import { context, metricsBatch, metricsLeads, metricsNow, metricsQuery, metricsRequest } from "./fixtures.js";

function value<T>({ result }: { result: Outcome<T> }): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

function reportingFixture({ now = metricsNow }: { now?: number } = {}) {
  const clock = createFakeClock({ initial: now });
  const repo = createMemoryMetricsRepo({});
  const report = vi.fn<PluginCapability<"report.metrics.v1">>();
  const options = { signal: new AbortController().signal };
  const dependencies = { context, repo, clock };
  const resultInput = { ...dependencies, leads: metricsLeads, query: metricsQuery };

  function sync({ request }: { request: MetricSyncRequest }) {
    return syncMetrics({ ...dependencies, report, request }, options);
  }

  async function ingest({ batch, syncId }: { batch: MetricBatch; syncId: string }) {
    report.mockResolvedValueOnce({ ok: true, value: batch });
    const receipt = await sync({ request: metricsRequest({ batch, syncId }) });
    expect(receipt).toEqual({ ok: true, value: { syncId, status: "stored" } });
  }

  return { repo, report, resultInput, ingest, sync };
}

const sevenDays = { start: "2026-10-29", end: "2026-11-05" };
const weekNow = Date.parse("2026-11-07T00:00:00Z");
const weekQuery = { ...metricsQuery, days: sevenDays };
const weekDates = ["2026-10-29", "2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"];

function campaignDay({ day, clicks }: { day: string; clicks: string }) {
  const row = metricsBatch.rows[0]!;
  return { ...row, day, metrics: { ...row.metrics, clicks } };
}

function weekBatch(changes: Partial<MetricBatch> = {}): MetricBatch {
  return {
    ...metricsBatch,
    days: sevenDays,
    retrievedAt: weekNow - 1000,
    dataThrough: Date.parse("2026-11-05T08:00:00Z"),
    rows: weekDates.map(day => campaignDay({ day, clicks: "1" })),
    ...changes,
  };
}

describe("metric ingestion partitions", () => {
  it("keeps account and campaign reporting for the same day independent", async () => {
    const fixture = reportingFixture();
    await fixture.ingest({ batch: metricsBatch, syncId: "campaign-sync" });
    const accountBatch: MetricBatch = {
      ...metricsBatch,
      grain: "account",
      mapping: { ...metricsBatch.mapping, grains: { account: { clicks: metricsBatch.mapping.grains.campaign!.clicks! } } },
      rows: [{ day: "2026-10-01", entity: { grain: "account" }, metrics: { clicks: "99" } }],
      reach: undefined,
    };
    await fixture.ingest({ batch: accountBatch, syncId: "account-sync" });
    const accountDays = value({ result: await fixture.repo.readDays({ context, query: { ...metricsQuery, grain: "account" } }) });
    expect(accountDays[0]?.batch.rows).toEqual(accountBatch.rows);
    expect(await campaignResults(fixture.resultInput)).toMatchObject({ ok: true, value: { campaigns: [{ metrics: { clicks: "5" } }] } });
  });

  it("keeps identical campaign IDs in different accounts independent", async () => {
    const fixture = reportingFixture();
    const otherAccount = "account-2";
    const otherBatch = { ...metricsBatch, accountId: otherAccount, rows: [campaignDay({ day: "2026-10-01", clicks: "23" })] };
    await fixture.ingest({ batch: metricsBatch, syncId: "shared-sync" });
    await fixture.ingest({ batch: otherBatch, syncId: "shared-sync" });
    const originalDays = value({ result: await fixture.repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } }) });
    const otherDays = value({ result: await fixture.repo.readDays({ context, query: { ...metricsQuery, grain: "campaign", accountId: otherAccount } }) });
    expect(originalDays[0]?.batch.rows).toEqual([metricsBatch.rows[0]]);
    expect(otherDays.map(day => day.batch.rows)).toEqual([otherBatch.rows, []]);
  });

  it("refuses the entire refresh when a row lands on the exclusive end date", async () => {
    const fixture = reportingFixture();
    await fixture.ingest({ batch: metricsBatch, syncId: "baseline" });
    const batch = {
      ...metricsBatch,
      retrievedAt: metricsNow,
      rows: [campaignDay({ day: "2026-10-01", clicks: "33" }), campaignDay({ day: "2026-10-03", clicks: "55" })],
    };
    fixture.report.mockResolvedValueOnce({ ok: true, value: batch });
    const refresh = await fixture.sync({ request: metricsRequest({ batch, syncId: "out-of-window" }) });
    expect(refresh).toMatchObject({ ok: false, error: { code: "invalid_input", retryable: false } });
    const results = value({ result: await campaignResults(fixture.resultInput) });
    expect(results.observations.map(day => day.syncId)).toEqual(["baseline", "baseline"]);
    expect(results.campaigns[0]?.metrics.clicks).toBe("5");
  });

  it("fills an uncovered day with partial evidence while retaining adjacent complete evidence", async () => {
    const fixture = reportingFixture();
    await fixture.ingest({ batch: metricsBatch, syncId: "baseline" });
    const days = { start: "2026-10-02", end: "2026-10-04" };
    const partial = {
      ...metricsBatch, days, complete: false, retrievedAt: metricsNow, reach: undefined,
      rows: [campaignDay({ day: "2026-10-02", clicks: "99" }), campaignDay({ day: "2026-10-03", clicks: "7" })],
    };
    await fixture.ingest({ batch: partial, syncId: "partial" });
    const results = value({ result: await campaignResults({ ...fixture.resultInput, query: { ...metricsQuery, days } }) });
    expect(results).toMatchObject({ complete: false, missingDays: [], campaigns: [{ metrics: { clicks: "10" } }] });
    expect(results.observations).toMatchObject([
      { day: "2026-10-02", syncId: "baseline", complete: true },
      { day: "2026-10-03", syncId: "partial", complete: false },
    ]);
  });
});

describe("seven-day reporting windows", () => {
  it("includes seven account-local days across the fall DST change", async () => {
    const fixture = reportingFixture({ now: weekNow });
    const rows = [
      campaignDay({ day: "2026-10-28", clicks: "100" }),
      ...weekDates.map(day => campaignDay({ day, clicks: "1" })),
      campaignDay({ day: "2026-11-05", clicks: "200" }),
    ];
    await fixture.ingest({ batch: weekBatch({ days: { start: "2026-10-28", end: "2026-11-06" }, rows }), syncId: "nine-days" });
    const results = value({ result: await campaignResults({ ...fixture.resultInput, query: weekQuery }) });
    expect(results).toMatchObject({ timezone: "America/Los_Angeles", complete: true, missingDays: [], campaigns: [{ metrics: { clicks: "7" } }] });
    expect(results.observations.map(day => day.day)).toEqual(weekDates);
    expect(results.periodReach).toEqual([]);
  });

  it("reports a missing day separately from complete days with zero rows", async () => {
    const fixture = reportingFixture({ now: weekNow });
    await fixture.ingest({ batch: weekBatch({ days: { start: "2026-10-29", end: "2026-11-01" }, rows: [], reach: undefined }), syncId: "before-gap" });
    await fixture.ingest({ batch: weekBatch({ days: { start: "2026-11-02", end: "2026-11-05" }, rows: [], reach: undefined }), syncId: "after-gap" });
    const results = value({ result: await campaignResults({ ...fixture.resultInput, query: weekQuery }) });
    expect(results).toMatchObject({ complete: false, missingDays: ["2026-11-01"] });
    expect(results.observations.map(day => day.day)).toEqual(["2026-10-29", "2026-10-30", "2026-10-31", "2026-11-02", "2026-11-03", "2026-11-04"]);
  });

  it("updates one day without replacing the exact seven-day reach", async () => {
    const fixture = reportingFixture({ now: weekNow });
    await fixture.ingest({ batch: weekBatch(), syncId: "week" });
    const day = "2026-11-01";
    const reach = [{ ...metricsBatch.reach![0]!, reach: "2" }];
    const replacement = weekBatch({ days: { start: day, end: "2026-11-02" }, retrievedAt: weekNow, restated: true, rows: [campaignDay({ day, clicks: "4" })], reach });
    await fixture.ingest({ batch: replacement, syncId: "correction" });
    const results = value({ result: await campaignResults({ ...fixture.resultInput, query: weekQuery }) });
    expect(results).toMatchObject({ complete: true, campaigns: [{ metrics: { clicks: "10" } }] });
    expect(results.observations.filter(observation => observation.syncId === "correction")).toMatchObject([
      { day, previousSyncId: "week", restated: true },
    ]);
    expect(results.periodReach).toEqual([{ syncId: "week", days: sevenDays, reach: metricsBatch.reach }]);
  });
});

describe("refresh after a provider rate limit", () => {
  const rateLimited = { ok: false, error: { code: "limit_exceeded", message: "Provider returned HTTP 429", retryable: true } } as const;

  it("keeps the previous report readable until a caller retries successfully", async () => {
    const fixture = reportingFixture();
    await fixture.ingest({ batch: metricsBatch, syncId: "baseline" });
    const batch = { ...metricsBatch, retrievedAt: metricsNow, rows: [campaignDay({ day: "2026-10-02", clicks: "8" })] };
    const request = metricsRequest({ batch, syncId: "refresh" });
    fixture.report.mockClear().mockResolvedValueOnce(rateLimited).mockResolvedValueOnce({ ok: true, value: batch });

    expect(await fixture.sync({ request })).toEqual(rateLimited);
    expect(fixture.report).toHaveBeenCalledOnce();
    const cached = value({ result: await campaignResults(fixture.resultInput) });
    expect(cached.campaigns[0]?.metrics.clicks).toBe("5");
    expect(cached.observations.map(day => day.syncId)).toEqual(["baseline", "baseline"]);

    expect(await fixture.sync({ request })).toEqual({ ok: true, value: { syncId: "refresh", status: "stored" } });
    expect(fixture.report).toHaveBeenCalledTimes(2);
    const refreshed = value({ result: await campaignResults(fixture.resultInput) });
    expect(refreshed.campaigns[0]?.metrics.clicks).toBe("8");
    expect(refreshed.observations).toMatchObject([
      { syncId: "refresh", previousSyncId: "baseline" }, { syncId: "refresh", previousSyncId: "baseline" },
    ]);
  });

  it("leaves seven days missing when the first refresh is rate-limited", async () => {
    const fixture = reportingFixture({ now: weekNow });
    const request = metricsRequest({ batch: weekBatch() });
    fixture.report.mockResolvedValueOnce(rateLimited);
    expect(await fixture.sync({ request })).toEqual(rateLimited);
    const results = value({ result: await campaignResults({ ...fixture.resultInput, query: weekQuery }) });
    expect(results).toMatchObject({ complete: false, observations: [], missingDays: weekDates, campaigns: [], periodReach: [] });
  });
});
