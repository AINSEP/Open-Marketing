import { z } from 'zod';
import { epochSchema, moneySchema, timeWindowSchema } from '../values/index.js';
import { metricBatchSchema } from '../metrics/index.js';

export const summaryInput = z.strictObject({
  window: timeWindowSchema.refine(window => window.end - window.start <= 366 * 86400000),
  limit: z.int().min(1).max(50).optional(),
});
const summary = z.strictObject({
  complete: z.boolean(), truncated: z.boolean().optional(),
  timezone: metricBatchSchema.shape.timezone, observedAt: epochSchema,
});
const count = z.int().nonnegative();
const trafficCounts = z.strictObject({ visitors: count, sessions: count.optional(), conversions: count.optional() });
const trafficRow = trafficCounts.extend({ channel: z.string().min(1).max(80), detail: z.string().min(1).max(200).optional() });
export const trafficSummaryOutput = summary.extend({
  // Provider-distinct visitors may appear in several channel rows.
  totals: trafficCounts,
  rows: z.array(trafficRow).max(50)
    .refine(rows => new Set(rows.map(row => JSON.stringify([row.channel, row.detail]))).size === rows.length)
    .refine(rows => rows.every((row, index) => index === 0 || rows[index - 1].visitors >= row.visitors)),
});

const micros = z.string().regex(/^(0|[1-9]\d{0,37})$/, { abort: true });
const salesRow = z.strictObject({
  currency: moneySchema.shape.currency,
  grossMicros: micros, refundsMicros: micros, netMicros: z.string().regex(/^(-?[1-9]\d{0,37}|0)$/, { abort: true }),
  orders: count, refunds: count.optional(), newCustomers: count.optional(),
}).refine(row => BigInt(row.grossMicros) - BigInt(row.refundsMicros) === BigInt(row.netMicros), 'Net must equal gross minus refunds');
export const salesSummaryOutput = summary.extend({
  totals: z.array(salesRow).max(20).refine(rows => new Set(rows.map(row => row.currency)).size === rows.length),
});
