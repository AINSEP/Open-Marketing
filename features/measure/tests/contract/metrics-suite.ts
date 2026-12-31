import { describe, expect, it } from "vitest";
import type { CallContext, MetricBatch } from "@open-marketing/contracts";
import type { MetricsRepoPort } from "../../index.js";
import { context, metricsBatch, metricsQuery, metricsRequest } from "../fixtures.js";

/** One B1 contract suite: both adapters exercise the same evidence assertions. */
export function metricsRepoSuite(required: { name: string; create: () => MetricsRepoPort }): void {
  describe(required.name, () => {
    it("keeps exact micros and returns independent evidence copies", async () => {
      const repo = required.create(), batch = structuredClone(metricsBatch);
      expect(await append({ repo, batch })).toEqual({ ok: true, value: { syncId: "sync-1", status: "stored" } });
      batch.rows[0]!.metrics.spend = "0";
      const read = await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } });
      expect(read.ok).toBe(true);
      if (!read.ok) return;
      expect(read.value.map(day => day.batch.rows.map(row => row.metrics.spend))).toEqual([["9007199254740993"], ["7"]]);
      read.value[0]!.batch.rows.length = 0;
      expect(await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } })).toMatchObject({ ok: true, value: [{ batch: { rows: [{ metrics: { spend: "9007199254740993" } }] } }, {}] });
    });
    it("leaves equal-time observations unchanged and accepts reconnect provenance", async () => {
      const repo = required.create(); await append({ repo });
      expect(await append({ repo, batch: { ...metricsBatch, rows: [] } })).toEqual({ ok: true, value: { syncId: "sync-1", status: "existing" } });
      expect(await append({ repo, batch: { ...metricsBatch, connectionId: "other" } })).toMatchObject({ ok: true, value: { status: "existing" } });
      expect(await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } })).toMatchObject({ ok: true, value: [{ batch: { rows: [{ metrics: { spend: "9007199254740993" } }] } }, {}] });
    });
    it("replaces entire days with complete empty observations and appends lineage", async () => {
      const repo = required.create(); await append({ repo });
      const batch = { ...metricsBatch, days: { start: "2026-10-02", end: "2026-10-03" }, retrievedAt: metricsBatch.retrievedAt + 1, restated: true, complete: true, rows: [] };
      await append({ repo, batch, syncId: "sync-2" });
      expect(await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } })).toMatchObject({ ok: true, value: [
        { day: "2026-10-01", syncId: "sync-1", previousSyncId: null },
        { day: "2026-10-02", syncId: "sync-2", previousSyncId: "sync-1", batch: { rows: [], complete: true, restated: true } },
      ] });
    });
    it("does not fill missing campaigns from older complete days", async () => {
      const repo = required.create(); await append({ repo });
      const row = metricsBatch.rows[0]!;
      await append({ repo, syncId: "sync-2", batch: { ...metricsBatch, retrievedAt: metricsBatch.retrievedAt + 1, complete: true, rows: [{ ...row, entity: { grain: "campaign", vendorCampaignId: "replacement" } }] } });
      const read = await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } });
      expect(read.ok && read.value.flatMap(day => day.batch.rows.map(row => row.entity))).toEqual([{ grain: "campaign", vendorCampaignId: "replacement" }]);
    });
    it.each([["sync-z", "sync-a"], ["sync-a", "sync-z"]])("keeps the first observation on equal retrieval times across %s/%s", async (first, second) => {
      const repo = required.create(); await append({ repo, syncId: first }); await append({ repo, syncId: second });
      await append({ repo, syncId: "later-arrival", batch: { ...metricsBatch, retrievedAt: metricsBatch.retrievedAt - 1, rows: [] } });
      expect(await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } })).toMatchObject({ ok: true, value: [{ syncId: first }, { syncId: first }] });
    });
    it("never downgrades complete days but upgrades incomplete evidence", async () => {
      const repo = required.create();
      await append({ repo, batch: { ...metricsBatch, complete: false } });
      await append({ repo, syncId: "complete", batch: { ...metricsBatch, retrievedAt: metricsBatch.retrievedAt + 1 } });
      await append({ repo, syncId: "incomplete", batch: { ...metricsBatch, retrievedAt: metricsBatch.retrievedAt + 2, complete: false, rows: [] } });
      expect(await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } })).toMatchObject({ ok: true, value: [
        { syncId: "complete", previousSyncId: "sync-1", batch: { complete: true } },
        { syncId: "complete", previousSyncId: "sync-1", batch: { complete: true } },
      ] });
    });
    it("updates the same days after reconnect, overwriting values rather than adding", async () => {
      const repo = required.create(); await append({ repo });
      const batch = { ...metricsBatch, connectionId: "reconnected", retrievedAt: metricsBatch.retrievedAt + 1,
        rows: metricsBatch.rows.map(row => ({ ...row, metrics: { ...row.metrics, spend: "5" } })) };
      expect(await append({ repo, batch, syncId: "new" })).toMatchObject({ ok: true, value: { status: "stored" } });
      for (const connectionId of [metricsQuery.connectionId, "reconnected"]) {
        const read = await repo.readDays({ context, query: { ...metricsQuery, connectionId, grain: "campaign" } });
        expect(read.ok && read.value.map(day => ({ days: day.batch.days, reach: day.batch.reach, spend: day.batch.rows[0]!.metrics.spend, previous: day.previousSyncId }))).toEqual([
          { days: { start: "2026-10-01", end: "2026-10-02" }, reach: undefined, spend: "5", previous: "sync-1" },
          { days: { start: "2026-10-02", end: "2026-10-03" }, reach: undefined, spend: "5", previous: "sync-1" },
        ]);
      }
    });
    it("stores reach by exact window, across reconnects, without summing or stale overwrites", async () => {
      const repo = required.create(); await append({ repo });
      const query = { ...metricsQuery, grain: "campaign" as const, connectionId: "new" };
      expect(await repo.readReach({ context, query: { ...query, days: { start: "2026-10-01", end: "2026-10-02" } } })).toEqual({ ok: true, value: [] });
      const reach = [{ ...metricsBatch.reach![0]!, reach: "20" }];
      await append({ repo, syncId: "new", batch: { ...metricsBatch, connectionId: "new", retrievedAt: metricsBatch.retrievedAt + 1, reach } });
      expect(await append({ repo, syncId: "old" })).toMatchObject({ ok: true, value: { status: "existing" } });
      expect(await repo.readReach({ context, query })).toEqual({ ok: true, value: [{ syncId: "new", days: query.days, reach }] });
      for (const foreign of [{ ...query, accountId: "other" }, { ...query, pluginId: "other" }, { ...query, grain: "ad" as const }]) expect(await repo.readReach({ context, query: foreign })).toEqual({ ok: true, value: [] });
      await append({ repo, syncId: "absent", batch: { ...metricsBatch, retrievedAt: metricsBatch.retrievedAt + 2, reach: undefined } });
      expect(await repo.readReach({ context, query })).toEqual({ ok: true, value: [] });
    });
    it("preserves account-local calendar boundaries across DST and leap day", async () => {
      const repo = required.create();
      for (const days of [{ start: "2026-11-01", end: "2026-11-03" }, { start: "2028-02-28", end: "2028-03-01" }]) {
        await append({ repo, syncId: days.start, batch: { ...metricsBatch, days, rows: [] } });
        const read = await repo.readDays({ context, query: { ...metricsQuery, days, grain: "campaign" } });
        expect(read.ok && read.value.map(day => day.batch.days)).toEqual([
          { start: days.start, end: days.start === "2026-11-01" ? "2026-11-02" : "2028-02-29" },
          { start: days.start === "2026-11-01" ? "2026-11-02" : "2028-02-29", end: days.end },
        ]);
        expect(read.ok && read.value.every(day => day.batch.timezone === metricsBatch.timezone)).toBe(true);
      }
    });
    it("bounds membership to 31 calendar days of the latest stored account day", async () => {
      const repo = required.create(); await append({ repo });
      const key = { pluginId: metricsBatch.pluginId, accountId: metricsBatch.accountId, vendorCampaignId: "campaign-1" };
      await append({ repo, syncId: "month-later", batch: { ...metricsBatch, days: { start: "2026-11-02", end: "2026-11-03" }, rows: [] } });
      expect(await repo.observedCampaigns({ context, keys: [key] })).toEqual({ ok: true, value: [] });
    });
    it("rejects non-ASCII sync IDs before storing evidence", async () => {
      const repo = required.create();
      expect(await append({ repo, syncId: "sync-𐀀" })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      expect(await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } })).toEqual({ ok: true, value: [] });
    });
    it("isolates every scope and account dimension", async () => {
      const repo = required.create(); await append({ repo });
      for (const query of [{ ...metricsQuery, pluginId: "other" }, { ...metricsQuery, accountId: "other" }]) expect(await repo.readDays({ context, query: { ...query, grain: "campaign" } })).toEqual({ ok: true, value: [] });
      for (const scope of [{ ...context.scope, ownerId: "other" }, { ...context.scope, workspaceId: "other" }]) expect(await repo.readDays({ context: { ...context, scope }, query: { ...metricsQuery, grain: "campaign" } })).toEqual({ ok: true, value: [] });
      expect(await repo.readDays({ context, query: { ...metricsQuery, grain: "account" } })).toEqual({ ok: true, value: [] });
      expect(await append({ repo, context: { ...context, scope: { ...context.scope, workspaceId: "other" } } })).toMatchObject({ ok: true, value: { status: "stored" } });
    });
    it("rejects partially invalid batches before publishing any days", async () => {
      const repo = required.create(), batch = structuredClone(metricsBatch); batch.rows[1]!.metrics.spend = "1.5";
      expect(await append({ repo, batch })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      expect(await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } })).toEqual({ ok: true, value: [] });
      expect(await append({ repo })).toMatchObject({ ok: true, value: { status: "stored" } });
    });
    it("requires the exact ad under its observed campaign and account", async () => {
      const repo = required.create();
      const key = { pluginId: metricsBatch.pluginId, accountId: metricsBatch.accountId, vendorCampaignId: "campaign-1", adId: "ad-1" };
      const batch: MetricBatch = { ...metricsBatch, grain: "ad", reach: undefined,
        mapping: { ...metricsBatch.mapping, grains: { ad: metricsBatch.mapping.grains.campaign } },
        rows: [{ ...metricsBatch.rows[0]!, entity: { grain: "ad", vendorCampaignId: key.vendorCampaignId, vendorAdGroupId: "group", vendorAdId: key.adId } }] };
      expect(await append({ repo, batch })).toMatchObject({ ok: true });
      expect(await repo.observedCampaigns({ context, keys: [key, { ...key, adId: "other" }, { ...key, accountId: "other" },
        { ...key, vendorCampaignId: "other" }] })).toEqual({ ok: true, value: [key] });
    });
    it("returns only requested stored campaign keys in scope, plugin and account", async () => {
      const repo = required.create();
      await append({ repo });
      const stored = { pluginId: metricsBatch.pluginId, accountId: metricsBatch.accountId, vendorCampaignId: "campaign-1" };
      const otherScope = { ...context, scope: { ...context.scope, workspaceId: "other" } };
      const batch = { ...metricsBatch, rows: [{ ...metricsBatch.rows[0]!, entity: { grain: "campaign" as const, vendorCampaignId: "other-scope" } }] };
      await append({ repo, context: otherScope, batch });
      expect(await repo.observedCampaigns({ context, keys: [stored, { ...stored, vendorCampaignId: "unknown" },
        { ...stored, pluginId: "other" }, { ...stored, accountId: "other" }, { ...stored, vendorCampaignId: "other-scope" }] })).toEqual({ ok: true, value: [stored] });
      expect(await repo.observedCampaigns({ context: otherScope, keys: [stored] })).toEqual({ ok: true, value: [] });
      expect(await repo.observedCampaigns({ context, keys: [] })).toEqual({ ok: true, value: [] });
    });
    it("rejects more than 100 campaign membership keys", async () => {
      const repo = required.create();
      const key = { pluginId: metricsBatch.pluginId, accountId: metricsBatch.accountId, vendorCampaignId: "campaign-1" };
      expect(await repo.observedCampaigns({ context, keys: Array(101).fill(key) })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    });
    it("fails rather than truncating when selected days exceed 5000 rows", async () => {
      const repo = required.create();
      for (const day of ["2026-10-01", "2026-10-02"]) await append({ repo, syncId: day, batch: { ...metricsBatch, days: { start: day, end: day === "2026-10-01" ? "2026-10-02" : "2026-10-03" }, rows: Array.from({ length: 5000 }, (_, index) => ({ ...metricsBatch.rows[0]!, day, entity: { grain: "campaign", vendorCampaignId: "campaign-" + index } })) } });
      expect(await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } })).toMatchObject({ ok: false, error: { code: "limit_exceeded" } });
    });
    it("cancels before mutation", async () => {
      const repo = required.create(), controller = new AbortController(); controller.abort();
      expect(await repo.append({ context, request: metricsRequest({}), batch: metricsBatch }, { signal: controller.signal })).toMatchObject({ ok: false, error: { code: "cancelled" } });
      expect(await repo.readDays({ context, query: { ...metricsQuery, grain: "campaign" } })).toEqual({ ok: true, value: [] });
    });
  });
}
export function append(required: { repo: MetricsRepoPort; batch?: MetricBatch; syncId?: string; context?: CallContext }) {
  return required.repo.append({ context: required.context ?? context, batch: required.batch ?? metricsBatch, request: metricsRequest(required) });
}
