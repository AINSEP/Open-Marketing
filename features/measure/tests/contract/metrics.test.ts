import { metricsRepoSuite } from "@open-marketing/measure/testing";
import { append } from "./metrics-suite.js";
import { expect, it, vi } from "vitest";
import { metricBatchSchema } from "@open-marketing/contracts";
import { createMemoryMetricsRepo, createSqlMetricsRepo } from "../../index.js";
import { context, metricsBatch, metricsQuery } from "../fixtures.js";
import { readFileSync } from "node:fs";
import { createSqlFixture as createBaseSqlFixture } from "../sql-fixture.js";

const partitionMigration = readFileSync(new URL("../../migrations/0006_metrics_partition.sql", import.meta.url), "utf8");
function createSqlFixture(required: Record<string, never>) {
  const fixture = createBaseSqlFixture(required);
  fixture.handle.exec(partitionMigration);
  return fixture;
}

metricsRepoSuite({ name: "memory metrics repository", create: () => createMemoryMetricsRepo({}) });
metricsRepoSuite({ name: "SQLite metrics repository", create: () => createSqlMetricsRepo({ database: createSqlFixture({}).database }) });
it("does not promote a campaign observation to ad evidence", async () => {
  const repo = createSqlMetricsRepo(createSqlFixture({}));
  await append({ repo });
  const key = { pluginId: metricsBatch.pluginId, accountId: metricsBatch.accountId, vendorCampaignId: "campaign-1", adId: "ad-1" };
  expect(await repo.observedCampaigns({ context, keys: [key] })).toEqual({ ok: true, value: [] });
});
it("decodes each stored SQL day once per read and uses portable ordering", async () => {
  const fixture = createSqlFixture({}), repo = createSqlMetricsRepo(fixture);
  await append({ repo });
  await append({ repo, syncId: "sync-2", batch: { ...metricsBatch, days: { start: "2026-10-03", end: "2026-10-04" }, rows: [], reach: undefined } });
  const parse = vi.spyOn(JSON, "parse"), validate = vi.spyOn(metricBatchSchema, "safeParse"), query = vi.spyOn(fixture.database, "query");
  try {
    const input = { context, query: { ...metricsQuery, grain: "campaign" as const, days: { start: "2026-10-01", end: "2026-10-04" } } };
    const read = await repo.readDays(input);
    expect(read).toMatchObject({ ok: true, value: [{ syncId: "sync-1" }, { syncId: "sync-1" }, { syncId: "sync-2" }] });
    expect(parse).toHaveBeenCalledTimes(3);
    expect(validate).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[0]![0].text).not.toMatch(/COLLATE BINARY/);
    parse.mockClear(); validate.mockClear();
    expect(await repo.readDays(input)).toEqual(read);
    expect(parse).toHaveBeenCalledTimes(3);
    expect(validate).toHaveBeenCalledTimes(3);
  } finally { parse.mockRestore(); validate.mockRestore(); query.mockRestore(); }
});
it.each([
  "UPDATE measure_metrics_partition SET previous_sync_id='' WHERE day='2026-10-02'",
  "UPDATE measure_metrics_partition SET day='2026-10-03' WHERE day='2026-10-02'",
])("validates every persisted SQL day: %s", async text => {
  const fixture = createSqlFixture({}), repo = createSqlMetricsRepo(fixture);
  await append({ repo });
  await fixture.database.query({ text });
  expect(await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign", days: { start: "2026-10-01", end: "2026-10-04" } } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
});
it("still rejects malformed stored batch evidence before publishing any cached days", async () => {
  const fixture = createSqlFixture({}), repo = createSqlMetricsRepo(fixture);
  await append({ repo });
  await fixture.database.query({ text: "UPDATE measure_metrics_partition SET batch_json=$1", values: [JSON.stringify({ ...metricsBatch, currency: "invalid" })] });
  expect(await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
});
it("rolls back batch and first day when the second SQL day insert fails", async () => {
  const fixture = createSqlFixture({}), repo = createSqlMetricsRepo(fixture);
  await fixture.database.query({ text: "CREATE TRIGGER fail_metrics_day BEFORE INSERT ON measure_metrics_partition WHEN NEW.day='2026-10-02' BEGIN SELECT RAISE(ABORT,'fixture failure'); END" });
  expect(await append({ repo })).toMatchObject({ ok: false, error: { code: "unavailable" } });
  expect((await fixture.database.query({ text: "SELECT COUNT(*) AS count FROM measure_metrics_reach" })).rows).toEqual([{ count: 0 }]);
  expect((await fixture.database.query({ text: "SELECT COUNT(*) AS count FROM measure_metrics_partition" })).rows).toEqual([{ count: 0 }]);
  await fixture.database.query({ text: "DROP TRIGGER fail_metrics_day" });
  expect(await append({ repo })).toMatchObject({ ok: true, value: { status: "stored" } });
});

it("leaves one SQL row per account/day and one reach row per exact window", async () => {
  const fixture = createSqlFixture({}), repo = createSqlMetricsRepo(fixture);
  await append({ repo });
  await append({ repo, syncId: "new", batch: { ...metricsBatch, connectionId: "new", retrievedAt: metricsBatch.retrievedAt + 1 } });
  expect(fixture.handle.prepare("SELECT day,sync_id,previous_sync_id FROM measure_metrics_partition ORDER BY day").all()).toEqual([
    { day: "2026-10-01", sync_id: "new", previous_sync_id: "sync-1" }, { day: "2026-10-02", sync_id: "new", previous_sync_id: "sync-1" },
  ]);
  expect(fixture.handle.prepare("SELECT COUNT(*) AS count FROM measure_metrics_reach").get()).toEqual({ count: 1 });
  expect(fixture.handle.prepare("SELECT name FROM sqlite_master WHERE name IN ('measure_metrics_batch','measure_metrics_day')").all()).toEqual([]);
  expect(partitionMigration).not.toMatch(/\bREPLACE\b|json_|AUTOINCREMENT|PRAGMA|COLLATE/i);
});
