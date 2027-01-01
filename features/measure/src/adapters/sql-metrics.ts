import { z } from "zod";
import { metricBatchSchema, parseBoundary } from "@open-marketing/contracts";
import type { MetricBatch, ObserverPort, Outcome, SqlSession } from "@open-marketing/contracts";
import { boundedMetricDays, metricCampaignGroups, metricDaySchema, metricPartition, metricReachSchema, metricMembershipStart, metricsBoundary, metricsFailure, metricsObservedSchema, metricsReadSchema, metricsScope, observationGrain, observedMetricCampaigns, parseMetricsAppend, reportingDays } from "../reporting/metrics.js";
import type { ObservedKey, MetricDay, MetricSyncReceipt, MetricReach, MetricsRepoPort } from "../reporting/metrics.js";

/** Transactional store-once metrics adapter. The server injects the serialized SQL
 * session and applies migrations. No jobs store, driver construction or startup I/O.
 * @complexity One indexed bounded day selection; <=32 inserts per append.
 * @example createSqlMetricsRepo({ database }, { observer }) */
export function createSqlMetricsRepo(required: { database: SqlSession }, optional?: { observer?: ObserverPort }): MetricsRepoPort {
  return {
    async append(input, options) {
      const parsed = parseMetricsAppend(input);
      if (!parsed.ok) return parsed;
      return metricsBoundary({ context: parsed.value.context, operation: "measure.metrics.append", observer: optional?.observer, work: () => required.database.transaction({ work: ({ session }) => appendTransaction({ ...parsed.value, session }) }) }, options);
    },
    async readDays(input, options) {
      const parsed = parseBoundary({ schema: metricsReadSchema, input });
      if (!parsed.ok) return parsed;
      return metricsBoundary({ context: parsed.value.context, operation: "measure.metrics.readDays", observer: optional?.observer, work: async () => {
        const rows = await latestRows({ session: required.database, scope: metricsScope(parsed.value), query: parsed.value.query });
        return decodeDays({ rows: rows.rows });
      } }, options);
    },
    async readReach(input, options) {
      const parsed = parseBoundary({ schema: metricsReadSchema, input });
      if (!parsed.ok) return parsed;
      return metricsBoundary({ context: parsed.value.context, operation: "measure.metrics.readReach", observer: optional?.observer, work: async () => {
        const { query } = parsed.value;
        const rows = await required.database.query({ text: "SELECT sync_id,reach_json FROM measure_metrics_reach WHERE scope_key=$1 AND plugin_id=$2 AND account_id=$3 AND grain=$4 AND day_start=$5 AND day_end=$6", values: [metricsScope(parsed.value), query.pluginId, query.accountId, query.grain, query.days.start, query.days.end] });
        const result: MetricReach[] = [];
        for (const row of rows.rows) {
          const reach = JSON.parse(String(row.reach_json));
          const decoded = parseBoundary({ schema: metricReachSchema, input: { syncId: row.sync_id, days: query.days, reach: reach === null ? undefined : reach } });
          if (!decoded.ok) return decoded;
          if (decoded.value.reach !== undefined) result.push(decoded.value);
        }
        return { ok: true, value: result };
      } }, options);
    },
    async observedCampaigns(input, options) {
      const parsed = parseBoundary({ schema: metricsObservedSchema, input });
      if (!parsed.ok) return parsed;
      return metricsBoundary({ context: parsed.value.context, operation: "measure.metrics.observedCampaigns", observer: optional?.observer,
        work: () => readObservedCampaigns({ session: required.database, scope: metricsScope(parsed.value), keys: parsed.value.keys }) }, options);
    },
  };
}
/** Two portable indexed reads per plugin/account group (<=100), latest 31 calendar days.
 * O(groups * 31 * rows) decode work, rows <=5,000; no JSON SQL or unbounded result buffer. */
async function readObservedCampaigns(required: { session: SqlSession; scope: string; keys: readonly ObservedKey[] }): Promise<Outcome<readonly ObservedKey[]>> {
  const observed: ObservedKey[] = [];
  for (const keys of metricCampaignGroups(required)) {
    const { pluginId, accountId } = keys[0]!;
    const grain = observationGrain(keys[0]!);
    const latest = await required.session.query({ text: "SELECT MAX(day) AS day FROM measure_metrics_partition WHERE scope_key=$1 AND plugin_id=$2 AND account_id=$3 AND grain=$4", values: [required.scope, pluginId, accountId, grain] });
    if (latest.rows[0]?.day == null) continue;
    const day = parseBoundary({ schema: metricDaySchema.shape.day, input: latest.rows[0].day });
    if (!day.ok) return day;
    const rows = await required.session.query({ text: "SELECT day,sync_id,batch_json FROM measure_metrics_partition WHERE scope_key=$1 AND plugin_id=$2 AND account_id=$3 AND grain=$4 AND day >= $5 ORDER BY day LIMIT 31", values: [required.scope, pluginId, accountId, grain, metricMembershipStart({ latestDay: day.value })] });
    const batches: MetricBatch[] = [];
    for (const row of rows.rows) {
      const decoded = decodeBatch({ json: row.batch_json });
      if (!decoded.ok) return decoded;
      batches.push(decoded.value);
    }
    observed.push(...observedMetricCampaigns({ keys, batches }));
  }
  return { ok: true, value: observed };
}
/** Any driver/commit throw rolls back through the injected transaction contract.
 * Day or reach write failures cannot leak partially updated evidence.
 * O(days) statements, <=32; conditional SQL upserts avoid read/write races. */
async function appendTransaction(required: Parameters<MetricsRepoPort["append"]>[0] & { session: SqlSession }): Promise<Outcome<MetricSyncReceipt>> {
  const { session, request, batch } = required, scope = metricsScope(required);
  let changed = false;
  for (const day of reportingDays({ days: batch.days })) {
    const partition = metricPartition({ batch, day, syncId: request.syncId, previousSyncId: null });
    const result = await session.query({ text: `INSERT INTO measure_metrics_partition
      (scope_key,plugin_id,account_id,grain,day,sync_id,previous_sync_id,connection_id,retrieved_at,complete,batch_json)
      VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,$8,$9,$10)
      ON CONFLICT (scope_key,plugin_id,account_id,grain,day) DO UPDATE SET
      previous_sync_id=measure_metrics_partition.sync_id,sync_id=excluded.sync_id,connection_id=excluded.connection_id,
      retrieved_at=excluded.retrieved_at,complete=excluded.complete,batch_json=excluded.batch_json
      WHERE excluded.retrieved_at > measure_metrics_partition.retrieved_at
      AND (excluded.complete=1 OR measure_metrics_partition.complete=0) RETURNING sync_id`,
      values: [scope, batch.pluginId, batch.accountId, batch.grain, day, request.syncId, batch.connectionId, batch.retrievedAt, batch.complete ? 1 : 0, JSON.stringify(partition.batch)] });
    if (result.rows.length > 0) changed = true;
  }
  const reach = await session.query({ text: `INSERT INTO measure_metrics_reach
    (scope_key,plugin_id,account_id,grain,day_start,day_end,sync_id,retrieved_at,reach_json)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    ON CONFLICT (scope_key,plugin_id,account_id,grain,day_start,day_end) DO UPDATE SET
    sync_id=excluded.sync_id,retrieved_at=excluded.retrieved_at,reach_json=excluded.reach_json
    WHERE excluded.retrieved_at > measure_metrics_reach.retrieved_at RETURNING sync_id`,
    values: [scope, batch.pluginId, batch.accountId, batch.grain, batch.days.start, batch.days.end, request.syncId, batch.retrievedAt, JSON.stringify(batch.reach ?? null)] });
  if (reach.rows.length > 0) changed = true;
  return { ok: true, value: { syncId: request.syncId, status: changed ? "stored" : "existing" } };
}
/** Direct indexed account/day read; connection identity is provenance only. */
function latestRows(required: { session: SqlSession; scope: string; query: Parameters<MetricsRepoPort["readDays"]>[0]["query"] }) {
  const { query } = required;
  return required.session.query({ text: `SELECT day,sync_id,previous_sync_id,batch_json FROM measure_metrics_partition
    WHERE scope_key=$1 AND plugin_id=$2 AND account_id=$3 AND grain=$4 AND day >= $5 AND day < $6
    ORDER BY day LIMIT 31`, values: [required.scope, query.pluginId, query.accountId, query.grain, query.days.start, query.days.end] });
}
const dayMetadataSchema = z.strictObject({ day: metricDaySchema.shape.day, syncId: metricDaySchema.shape.syncId, previousSyncId: metricDaySchema.shape.previousSyncId });
/** Validate every stored day independently; reject >5,000 combined rows.
 * O(rows + days) decode work, <=31 partitions of <=5,000 rows each. */
function decodeDays({ rows }: { rows: readonly Readonly<Record<string, unknown>>[] }): Outcome<readonly MetricDay[]> {
  const partitions: MetricDay[] = [];
  for (const row of rows) {
    const parsed = parseBoundary({ schema: dayMetadataSchema, input: { day: row.day, syncId: row.sync_id, previousSyncId: row.previous_sync_id } });
    if (!parsed.ok) return parsed;
    const decoded = decodeBatch({ json: row.batch_json });
    if (!decoded.ok) return decoded;
    const batch = decoded.value;
    if (parsed.value.day < batch.days.start || parsed.value.day >= batch.days.end) return metricsFailure({ code: "invalid_input", message: "Reporting day is outside batch window" });
    partitions.push(metricPartition({ ...parsed.value, batch }));
  }
  return boundedMetricDays({ partitions });
}
/** Persisted JSON is tainted; parsing throws are redacted by metricsBoundary. */
function decodeBatch(required: { json: unknown }): Outcome<MetricBatch> {
  return parseBoundary({ schema: metricBatchSchema, input: JSON.parse(String(required.json)) });
}
