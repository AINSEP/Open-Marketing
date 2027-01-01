import { z } from "zod";
import { generationAllowanceSettingsSchema, generationCostQuoteSchema, moneySchema, timeWindowSchema, idSchema, epochSchema } from "@open-marketing/contracts";
import { dispatchRequestSchema, generationRequestSchema, settlementSchema } from "./rules.js";
import type { AdSpendCap } from "./types.js";
const halt = z.strictObject({ haltId: idSchema, adAccountId: idSchema, epoch: epochSchema, remoteStatus: z.enum(["pending", "stopped", "partial", "unknown"]) });
const permit = z.strictObject({ operationId: idSchema, argumentsDigest: z.string(), approvalId: idSchema, expiresAt: epochSchema, reservationId: idSchema });
const reservation = z.strictObject({ reservationId: idSchema, operationId: idSchema, quoteId: idSchema, dispatchDay: idSchema, allowanceRevision: epochSchema, amount: moneySchema, kind: z.enum(["normal_write", "exact_spend"]) });
export const cutMandateKeySchema = z.tuple([idSchema, idSchema]);
const cutMandateKey = z.string().refine(key => {
 try {
  const parsed = cutMandateKeySchema.safeParse(JSON.parse(key));
  return parsed.success && JSON.stringify(parsed.data) === key;
 } catch { /* Malformed keys cannot identify an authorized mandate. */ return false; }
});
const positiveMoney = moneySchema.refine(amount => amount.minorUnits > 0);
const adSpendCapFields = { daily: positiveMoney, weekly: positiveMoney.optional(), monthly: positiveMoney };
const withinLimit = (smaller: AdSpendCap["daily"], larger: AdSpendCap["daily"]) =>
 smaller.currency === larger.currency && smaller.minorUnits <= larger.minorUnits;
const validCapAmounts = ({ daily, weekly, monthly }: Pick<AdSpendCap, "daily" | "weekly" | "monthly">) =>
 withinLimit(daily, monthly) && (!weekly || (withinLimit(daily, weekly) && withinLimit(weekly, monthly)));
export const adSpendCapEditSchema = z.union([
 z.strictObject({ ...adSpendCapFields, expectedRevision: epochSchema }).refine(validCapAmounts),
 z.strictObject({ remove: z.literal(true), expectedRevision: epochSchema }),
]);
const adSpendCap = z.strictObject({ ...adSpendCapFields, revision: epochSchema }).refine(validCapAmounts);
/** Durable snapshots are tainted DB output; strict decoding must precede any decision. */
export const safetyStateSchema = z.strictObject({
 revision: epochSchema,
 halts: z.record(z.string(), halt),
 reservations: z.record(z.string(), z.strictObject({ request: dispatchRequestSchema, permit, amount: moneySchema.nullable(), window: timeWindowSchema.nullable() })),
 cutMandates: z.record(cutMandateKey, z.strictObject({ granted: z.boolean(), updatedAt: epochSchema })).default({}),
 adSpendCap: adSpendCap.nullable().default(null),
 settings: generationAllowanceSettingsSchema,
 cycle: z.strictObject({ day: idSchema, timezone: idSchema, end: epochSchema }).nullable(),
 generations: z.record(z.string(), z.strictObject({ request: generationRequestSchema, quote: generationCostQuoteSchema, reservation, latestObservation: idSchema.nullable(), actual: epochSchema.nullable() })),
 observations: z.record(z.string(), settlementSchema),
 discrepancy: z.boolean(),
 journal: z.array(z.strictObject({ kind: idSchema, operationId: idSchema, at: epochSchema, correlationId: idSchema, traceId: idSchema, runId: idSchema.optional(), value: z.json() })).max(10_000),
});
