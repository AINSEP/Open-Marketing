/** Memory and CPU readings for OM's own processes. Unmeasured values are null, never zero. */
import { z } from 'zod';
import { epochSchema } from '../values/index.js';

export const memoryPath = '/api/diagnostics/memory';
export const memoryMetricSchema = z.enum(['physical-footprint', 'private-working-set', 'committed', 'rss', 'mixed-rss', 'mixed']);
const bytes = z.number().int().nonnegative().nullable();
const percent = z.number().nonnegative().nullable();

/** Subtotal for a group or for everything OM runs. */
export const memoryMetricsSchema = z.strictObject({
  rssBytes: bytes, memoryMetric: memoryMetricSchema, cpuPercent: percent, memoryWarning: z.boolean(), cpuWarning: z.boolean(),
});
/** One process: executable basename only, never arguments. */
export const memoryProcessSchema = z.strictObject({
  pid: z.number().int().positive(), name: z.string().max(128), role: z.enum(['app', 'server', 'agent', 'process']),
  rssBytes: bytes, memoryMetric: memoryMetricSchema, cpuPercent: percent, cpuWarning: z.boolean(),
});
export const memoryGroupSchema = memoryMetricsSchema.extend({
  id: z.enum(['app', 'server', 'agent']), processes: z.array(memoryProcessSchema).max(512),
});
export const memorySnapshotSchema = z.strictObject({
  status: z.enum(['available', 'unavailable']), sampledAt: epochSchema, pollIntervalMs: z.number().int().positive(),
  total: memoryMetricsSchema, groups: z.array(memoryGroupSchema).max(3),
});
export type MemoryMetrics = z.infer<typeof memoryMetricsSchema>;
export type MemoryProcess = z.infer<typeof memoryProcessSchema>;
export type MemoryGroup = z.infer<typeof memoryGroupSchema>;
export type MemorySnapshot = z.infer<typeof memorySnapshotSchema>;
