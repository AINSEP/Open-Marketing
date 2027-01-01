import { parseBoundary } from "@open-marketing/contracts";
import { boundedMetricDays, matchesMetricsQuery, metricCampaignGroups, metricMembershipStart, metricPartition, metricsBoundary, metricsObservedSchema, metricsReadSchema, metricsScope, newerMetricDay, observationGrain, observedMetricCampaigns, parseMetricsAppend, reportingDays } from "../reporting/metrics.js";
import type { MetricDay, MetricReach, MetricsRepoPort } from "../reporting/metrics.js";

/** Isolated reference store. Publication is synchronous after validation; callers
 * receive copies. Reads scan stored partitions, returning <=31 days / 5,000 rows. */
export function createMemoryMetricsRepo(_required: Record<string, never>): MetricsRepoPort {
  const days = new Map<string, { scope: string; partition: MetricDay }>();
  const reaches = new Map<string, { retrievedAt: number; value: MetricReach }>();
  return {
    async append(input, options) {
      return metricsBoundary({ context: input.context, operation: "measure.metrics.append", work: async () => {
        const parsed = parseMetricsAppend(input);
        if (!parsed.ok) return parsed;
        const { batch, request } = parsed.value, scope = metricsScope(parsed.value);
        let changed = false;
        for (const day of reportingDays({ days: batch.days })) {
          const key = JSON.stringify([scope, batch.pluginId, batch.accountId, batch.grain, day]);
          const prior = days.get(key)?.partition;
          const partition = metricPartition({ batch, day, syncId: request.syncId, previousSyncId: prior?.syncId ?? null });
          if (prior && !newerMetricDay({ left: partition, right: prior })) continue;
          days.set(key, structuredClone({ scope, partition }));
          changed = true;
        }
        const key = reachKey({ scope, query: batch }), prior = reaches.get(key);
        if (!prior || batch.retrievedAt > prior.retrievedAt) {
          reaches.set(key, structuredClone({ retrievedAt: batch.retrievedAt, value: { syncId: request.syncId, days: batch.days, reach: batch.reach } }));
          changed = true;
        }
        return { ok: true, value: { syncId: request.syncId, status: changed ? "stored" : "existing" } };
      } }, options);
    },
    async readDays(input, options) {
      return metricsBoundary({ context: input.context, operation: "measure.metrics.readDays", work: async () => {
        const parsed = parseBoundary({ schema: metricsReadSchema, input });
        if (!parsed.ok) return parsed;
        const scope = metricsScope(parsed.value);
        const partitions = [...days.values()].filter(record => record.scope === scope && matchesMetricsQuery({ partition: record.partition, query: parsed.value.query })).map(record => record.partition);
        return boundedMetricDays({ partitions: structuredClone(partitions.sort((left, right) => left.day.localeCompare(right.day))) });
      } }, options);
    },
    async readReach(input, options) {
      return metricsBoundary({ context: input.context, operation: "measure.metrics.readReach", work: async () => {
        const parsed = parseBoundary({ schema: metricsReadSchema, input });
        if (!parsed.ok) return parsed;
        const value = reaches.get(reachKey({ scope: metricsScope(parsed.value), query: parsed.value.query }))?.value;
        return { ok: true, value: value?.reach === undefined ? [] : [structuredClone(value)] };
      } }, options);
    },
    async observedCampaigns(input, options) {
      const parsed = parseBoundary({ schema: metricsObservedSchema, input });
      if (!parsed.ok) return parsed;
      return metricsBoundary({ context: parsed.value.context, operation: "measure.metrics.observedCampaigns", work: async () => {
        const scoped = [...days.values()].filter(record => record.scope === metricsScope(parsed.value));
        const observed = metricCampaignGroups(parsed.value).flatMap(keys => {
          const { pluginId, accountId } = keys[0]!;
          const grain = observationGrain(keys[0]!);
          const partitions = scoped.map(record => record.partition).filter(({ batch }) => batch.pluginId === pluginId && batch.accountId === accountId && batch.grain === grain);
          const latestDay = partitions.map(partition => partition.day).sort().at(-1);
          if (!latestDay) return [];
          const start = metricMembershipStart({ latestDay });
          return observedMetricCampaigns({ keys, batches: partitions.filter(partition => partition.day >= start).map(partition => partition.batch) });
        });
        return { ok: true, value: observed };
      } }, options);
    },
  };
}
function reachKey(required: { scope: string; query: Parameters<MetricsRepoPort["readDays"]>[0]["query"] | MetricDay["batch"] }): string {
  const { query } = required;
  return JSON.stringify([required.scope, query.pluginId, query.accountId, query.grain, query.days.start, query.days.end]);
}
