import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MetricBatch, ObserverEvent } from "@open-marketing/contracts";
import { createSqlMetricsRepo } from "../index.js";
import { context, metricsBatch, metricsQuery, metricsRequest } from "./fixtures.js";
import { createSqlFixture } from "./sql-fixture.js";

const migration = readFileSync(new URL("../migrations/0006_metrics_partition.sql", import.meta.url), "utf8");
const query = { ...metricsQuery, grain: "campaign" as const };
const key = { pluginId: query.pluginId, accountId: query.accountId, vendorCampaignId: "campaign-1" };
const invalid = { ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false } };

function setup() {
  const fixture = createSqlFixture({});
  fixture.handle.exec(migration);
  const repo = createSqlMetricsRepo(fixture);
  return {
    ...fixture, repo,
    append({ batch = metricsBatch, syncId = "sync-1" }: { batch?: MetricBatch; syncId?: string } = {}) {
      return repo.append({ context, batch, request: metricsRequest({ batch, syncId }) });
    },
  };
}

describe("SQLite metrics evidence", () => {
  it("round-trips newer incomplete day rows with exact seeded micros and lineage", async () => {
    const f = setup();
    const first = { ...metricsBatch, complete: false, reach: undefined };
    expect(await f.append({ batch: first })).toEqual({ ok: true, value: { status: "stored", syncId: "sync-1" } });
    let seed = 9876;
    const rows = first.rows.map(row => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return { ...row, metrics: { ...row.metrics, spend: (9007199254740993n + BigInt(seed)).toString() } };
    });
    const changed = { ...first, rows, retrievedAt: first.retrievedAt + 1 };
    expect(await f.append({ batch: changed, syncId: "replacement" })).toEqual({ ok: true, value: { status: "stored", syncId: "replacement" } });
    const read = await f.repo.readDays({ context, query });
    expect(read.ok && read.value.map(day => ({ syncId: day.syncId, previousSyncId: day.previousSyncId, rows: day.batch.rows })))
      .toEqual(rows.map(row => ({ syncId: "replacement", previousSyncId: "sync-1", rows: [row] })));
  });

  it("does not include the exclusive end day when it has separately persisted evidence", async () => {
    const f = setup();
    expect(await f.append()).toEqual({ ok: true, value: { status: "stored", syncId: "sync-1" } });
    const row = { ...metricsBatch.rows[0]!, day: "2026-10-03" };
    const next = { ...metricsBatch, days: { start: row.day, end: "2026-10-04" }, rows: [row], reach: undefined };
    expect(await f.append({ batch: next, syncId: "sync-end" })).toEqual({ ok: true, value: { status: "stored", syncId: "sync-end" } });
    const read = await f.repo.readDays({ context, query });
    expect(read.ok && read.value.map(day => ({ day: day.day, syncId: day.syncId }))).toEqual([
      { day: "2026-10-01", syncId: "sync-1" }, { day: "2026-10-02", syncId: "sync-1" },
    ]);
  });

  it("rejects an invalid decoded reach row and returns the repaired exact-window observation", async () => {
    const f = setup();
    expect(await f.append()).toEqual({ ok: true, value: { status: "stored", syncId: "sync-1" } });
    const replace = f.handle.prepare("UPDATE measure_metrics_reach SET reach_json=? WHERE sync_id='sync-1'");
    replace.run(JSON.stringify([{ ...metricsBatch.reach![0], reach: "1.125" }]));
    expect(await f.repo.readReach({ context, query })).toEqual(invalid);
    replace.run(JSON.stringify(metricsBatch.reach));
    expect(await f.repo.readReach({ context, query })).toEqual({
      ok: true, value: [{ syncId: "sync-1", days: query.days, reach: metricsBatch.reach }],
    });
  });

  it("rejects a malformed latest SQL day before reporting campaign membership", async () => {
    const f = setup();
    expect(await f.append()).toEqual({ ok: true, value: { status: "stored", syncId: "sync-1" } });
    f.handle.exec("UPDATE measure_metrics_partition SET day='not-a-day' WHERE day='2026-10-02'");
    expect(await f.repo.observedCampaigns({ context, keys: [key] })).toEqual(invalid);
  });

  it("rejects a malformed stored batch before reporting partial campaign membership", async () => {
    const f = setup();
    expect(await f.append()).toEqual({ ok: true, value: { status: "stored", syncId: "sync-1" } });
    f.handle.exec("UPDATE measure_metrics_partition SET batch_json='{}' WHERE day='2026-10-02'");
    expect(await f.repo.observedCampaigns({ context, keys: [key] })).toEqual(invalid);
  });

  it("observes metric writes and all scoped reads with the same trace", async () => {
    const f = setup();
    const entries: ObserverEvent[] = [];
    const repo = createSqlMetricsRepo(f, { observer: { observe: entry => entries.push(entry) } });
    expect(await repo.append({ context, batch: metricsBatch, request: metricsRequest({}) })).toEqual({ ok: true, value: { status: "stored", syncId: "sync-1" } });
    const days = await repo.readDays({ context, query });
    expect(days.ok && days.value.flatMap(day => day.batch.rows)).toEqual(metricsBatch.rows);
    expect(await repo.readReach({ context, query })).toEqual({ ok: true, value: [{ syncId: "sync-1", days: query.days, reach: metricsBatch.reach }] });
    expect(await repo.observedCampaigns({ context, keys: [key] })).toEqual({ ok: true, value: [key] });
    const trace = { correlationId: context.correlationId, traceId: context.traceId, runId: undefined, outcome: "succeeded" };
    expect(entries).toEqual([
      { ...trace, operation: "measure.metrics.append" },
      { ...trace, operation: "measure.metrics.readDays" },
      { ...trace, operation: "measure.metrics.readReach" },
      { ...trace, operation: "measure.metrics.observedCampaigns" },
    ]);
  });

  it("refuses an inverted metric read window before reading days or reach", async () => {
    const f = setup();
    expect(await f.append()).toEqual({ ok: true, value: { status: "stored", syncId: "sync-1" } });
    const reversed = { ...query, days: { start: query.days.end, end: query.days.start } };
    expect(await f.repo.readDays({ context, query: reversed })).toEqual(invalid);
    expect(await f.repo.readReach({ context, query: reversed })).toEqual(invalid);
  });
});
