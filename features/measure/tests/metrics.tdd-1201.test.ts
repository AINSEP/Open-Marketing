import { expect, it } from "vitest";
import type { CampaignKey, ObserverEvent } from "@open-marketing/contracts";
import { campaignResultsQuerySchema, metricDaySchema, metricSyncRequestSchema } from "../index.js";
import {
  boundedMetricDays, matchesMetricsQuery, metricCampaignGroups, metricMembershipStart, metricPartition,
  metricsBoundary, metricsScope, newerMetricDay, observedMetricCampaigns, parseMetricsAppend, reportingDays,
} from "../src/reporting/metrics.js";
import { context, metricsBatch, metricsQuery, metricsRequest } from "./fixtures.js";

const point = { pluginId: metricsBatch.pluginId, accountId: metricsBatch.accountId, vendorCampaignId: "campaign-1" };

it("round-trips seeded half-open ranges through 31 days and rejects longer ranges", () => {
  const start = "2028-02-15";
  const date = ({ offset }: { offset: number }) => new Date(Date.UTC(2028, 1, 15 + offset)).toISOString().slice(0, 10);
  let seed = 647;
  for (let index = 0; index < 40; index++) {
    seed = (seed * 48271) % 2147483647;
    const span = index < 2 ? 31 + index : 1 + seed % 40;
    const days = { start, end: date({ offset: span }) };
    const query = { ...metricsQuery, days };
    const parsed = campaignResultsQuerySchema.safeParse(JSON.parse(JSON.stringify(query)));
    expect(parsed.success ? parsed.data : "invalid_input").toEqual(span <= 31 ? query : "invalid_input");
  }
});

it("rejects non-ASCII or whitespace in a sync ID and retains printable ASCII IDs", () => {
  const valid = metricsRequest({ syncId: "sync-!~" });
  expect(metricSyncRequestSchema.parse(valid)).toEqual(valid);
  for (const syncId of ["sync 1", "sync-é", "sync\n1"]) {
    const parsed = metricSyncRequestSchema.safeParse({ ...valid, syncId });
    expect(parsed.success ? parsed.data.syncId : parsed.error.issues[0]?.path).toEqual(["syncId"]);
  }
});

it("binds a repository append to the requested connection and preserves a matching payload", () => {
  const input = { context, request: metricsRequest({}), batch: metricsBatch };
  expect(parseMetricsAppend(input)).toEqual({ ok: true, value: input });
  expect(parseMetricsAppend({ ...input, batch: { ...metricsBatch, connectionId: "reconnect" } })).toEqual({
    ok: false, error: { code: "conflict", message: "Metric batch does not match sync request", retryable: false },
  });
});

it("rejects a partition labelled on the batch's exclusive end day", () => {
  const partition = { day: metricsBatch.days.end, syncId: "sync-1", previousSyncId: null, batch: metricsBatch };
  const parsed = metricDaySchema.safeParse(partition);
  expect(parsed.success ? parsed.data.day : parsed.error.issues[0]?.code).toBe("custom");
});

it("scopes account evidence by owner and workspace independently of calling principal", () => {
  const changedPrincipal = { ...context, principal: { kind: "service" as const, serviceId: "reconnected" } };
  const changedOwner = { ...context, scope: { ...context.scope, ownerId: "owner-2" } };
  const changedWorkspace = { ...context, scope: { ...context.scope, workspaceId: "workspace-2" } };
  expect([context, changedPrincipal, changedOwner, changedWorkspace].map(value => JSON.parse(metricsScope({ context: value })))).toEqual([
    ["owner", "workspace"], ["owner", "workspace"], ["owner-2", "workspace"], ["owner", "workspace-2"],
  ]);
});

it("groups a seeded interleaving of campaign keys by provider and account in input order", () => {
  const expected: CampaignKey[][] = [[], [], [], []];
  const keys: CampaignKey[] = [];
  let seed = 53;
  for (let index = 0; index < 35; index++) {
    seed = (seed * 48271) % 2147483647;
    const bucket = index < 4 ? index : seed % 4;
    const key = { pluginId: "plugin-" + (bucket % 2), accountId: "account-" + Math.floor(bucket / 2), vendorCampaignId: "campaign-" + index };
    expected[bucket]!.push(key);
    keys.push(key);
  }
  expect(metricCampaignGroups({ keys })).toEqual(expected);
});

it("keeps only requested campaign grain membership and preserves requested order", () => {
  const next = { ...point, vendorCampaignId: "campaign-2" };
  const ad = { ...point, vendorCampaignId: "ad-grain-campaign" };
  const foreign = { ...point, accountId: "other" };
  const template = metricsBatch.rows[0]!;
  const batches = [
    metricsBatch,
    { ...metricsBatch, rows: [{ ...template, entity: { grain: "campaign" as const, vendorCampaignId: next.vendorCampaignId } }] },
    { ...metricsBatch, grain: "ad" as const, rows: [{ ...template, entity: { grain: "ad" as const, vendorCampaignId: ad.vendorCampaignId, vendorAdGroupId: "group-1", vendorAdId: "ad-1" } }] },
  ];
  expect(observedMetricCampaigns({ keys: [next, ad, foreign, point], batches })).toEqual([next, point]);
});

it("enumerates exactly seven leap-week dates with the upper bound excluded", () => {
  expect(reportingDays({ days: { start: "2028-02-26", end: "2028-03-04" } })).toEqual([
    "2028-02-26", "2028-02-27", "2028-02-28", "2028-02-29", "2028-03-01", "2028-03-02", "2028-03-03",
  ]);
});

it("selects only the requested day's rows and carries lineage without period reach", () => {
  const part = metricPartition({ batch: metricsBatch, day: "2026-10-02", syncId: "restatement", previousSyncId: "original" });
  const { reach: _periodReach, ...batch } = metricsBatch;
  expect(part).toEqual({
    syncId: "restatement", previousSyncId: "original", day: "2026-10-02",
    batch: { ...batch, days: { start: "2026-10-02", end: "2026-10-03" }, rows: [metricsBatch.rows[1]] },
  });
});

it("retains account evidence after reconnect and excludes the query end day", () => {
  const partition = metricPartition({ batch: metricsBatch, day: "2026-10-02", syncId: "sync-1", previousSyncId: null });
  const query = { ...metricsQuery, grain: "campaign" as const, connectionId: "different-connection" };
  expect([
    matchesMetricsQuery({ partition, query }),
    matchesMetricsQuery({ partition, query: { ...query, days: { start: "2026-10-01", end: "2026-10-02" } } }),
  ]).toEqual([true, false]);
});

it("keeps existing completeness when a newer observation is partial and retains the original on ties", () => {
  const right = metricPartition({ batch: metricsBatch, day: "2026-10-01", syncId: "original", previousSyncId: null });
  const candidate = ({ retrievedAt, complete }: { retrievedAt: number; complete: boolean }) => ({
    ...right, syncId: "candidate", batch: { ...right.batch, retrievedAt, complete },
  });
  expect([
    newerMetricDay({ right, left: candidate({ retrievedAt: metricsBatch.retrievedAt, complete: true }) }),
    newerMetricDay({ right, left: candidate({ retrievedAt: metricsBatch.retrievedAt + 1, complete: false }) }),
    newerMetricDay({ right, left: candidate({ retrievedAt: metricsBatch.retrievedAt + 1, complete: true }) }),
  ]).toEqual([false, false, true]);
});

it("includes February leap day in the inclusive 31-day membership lookback", () => {
  expect(metricMembershipStart({ latestDay: "2028-03-30" })).toBe("2028-02-29");
});

it("returns chronological evidence at 5000 rows and rejects the 5001st row", () => {
  const first = metricPartition({ batch: metricsBatch, day: "2026-10-01", syncId: "first", previousSyncId: null });
  const second = metricPartition({ batch: metricsBatch, day: "2026-10-02", syncId: "second", previousSyncId: null });
  const large = { ...first, batch: { ...first.batch, rows: Array.from({ length: 4999 }, (_, index) => ({
    ...first.batch.rows[0]!, entity: { grain: "campaign" as const, vendorCampaignId: "campaign-" + index },
  })) } };
  expect(boundedMetricDays({ partitions: [second, large] })).toEqual({ ok: true, value: [large, second] });
  expect(boundedMetricDays({ partitions: [second, large, first] })).toEqual({
    ok: false, error: { code: "limit_exceeded", message: "Reporting read exceeds 5000 rows", retryable: false },
  });
});

it("records the sanitized outcome and original correlation when boundary work throws", async () => {
  const records: ObserverEvent[] = [];
  const observedContext = { ...context, runId: "job-1" };
  const result = await metricsBoundary({
    context: observedContext, operation: "measure.fixture",
    observer: { observe(record) { records.push(record); } },
    async work() { throw new Error("provider-secret"); },
  });
  expect(result).toEqual({ ok: false, error: { code: "unavailable", message: "Reporting boundary failed", retryable: false, cause: "Error" } });
  expect(records).toEqual([{ operation: "measure.fixture", outcome: "unavailable", correlationId: "correlation", traceId: "trace", runId: "job-1", vendorMessage: "Error" }]);
});
