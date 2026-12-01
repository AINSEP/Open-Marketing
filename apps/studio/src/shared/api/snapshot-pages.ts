import { moneySchema } from "@open-marketing/contracts";
import type { Money } from "@open-marketing/contracts";
import { z } from "zod";
import { displayId } from "./lead-oauth.js";

const title = z.string().min(1).max(200);
const detail = z.string().max(1024);
const evidenceList = z.array(detail).max(100);
const creativeSchema = z.strictObject({
  generations: z.array(z.strictObject({
    id: displayId, title, brief: detail, status: z.enum(["review", "pending", "succeeded", "failed", "unknown"]),
    quote: moneySchema.nullable(), estimated: moneySchema.nullable(), actual: moneySchema.nullable(), costEvidence: detail,
    allowanceClassification: z.enum(["within_allowance", "over_allowance", "unknown_cost"]), approvalCardId: displayId.nullable(),
  })).max(100),
  assets: z.array(z.strictObject({
    id: displayId, title, dimensions: z.string().max(100), originalId: displayId.nullable(), crop: detail.nullable(),
    provenance: detail, cost: moneySchema.nullable(), costEvidence: detail, importEvidence: detail,
  })).max(100),
});
const campaignsSchema = z.strictObject({
  drafts: z.array(z.strictObject({
    id: displayId, title, status: z.literal("paused"), review: z.enum(["ready", "blocked", "unavailable"]),
    reasons: evidenceList, approvalCardId: displayId.nullable(),
  })).max(100),
  halts: z.array(z.strictObject({
    id: displayId, account: title, localBarrier: z.enum(["blocked", "unconfirmed"]),
    remoteStop: z.enum(["stopped", "pending", "partial", "unknown"]), detail, operationId: displayId, auditId: displayId,
  })).max(100),
  allowances: z.array(z.strictObject({
    id: z.enum(["image-generation", "paid-sending"]), title, daily: moneySchema, used: moneySchema,
    reserved: moneySchema, remaining: moneySchema, timezone: z.string().min(1).max(100), reset: detail, revision: detail,
  })).max(100),
});
const operationsSchema = z.strictObject({
  reports: z.array(z.strictObject({
    id: displayId, title, source: z.enum(["om_ledger", "platform_report", "om_attribution"]),
    period: title, freshness: detail, gaps: evidenceList, restates: displayId.nullable(),
    cac: moneySchema.nullable(), cacReason: detail.nullable(),
  })).max(100),
  connections: z.array(z.strictObject({
    id: displayId, title, status: z.enum(["connected", "reauthentication_required", "not_connected"]), scope: detail, recovery: detail,
  })).max(100),
  plugins: z.array(z.strictObject({
    id: displayId, title, version: z.string().min(1).max(100), status: z.enum(["admitted", "update_requires_review", "revoked"]), authority: detail, recovery: detail,
  })).max(100),
  measurementGrant: z.strictObject({ status: z.enum(["active", "revoked", "unavailable"]), events: evidenceList, destinations: evidenceList, purposes: evidenceList, detail }),
  activity: z.array(z.strictObject({
    id: displayId, title, status: z.enum(["recorded", "pending", "unknown"]), operationId: displayId,
    jobId: displayId.nullable(), auditId: displayId.nullable(), detail,
  })).max(100),
});
export const snapshotPagesSchema = z.strictObject({ creative: creativeSchema, campaigns: campaignsSchema, operations: operationsSchema });

type ReadonlyPage<T> = T extends Money ? Money : { readonly [K in keyof T]: ReadonlyPage<T[K]> };
/** Server-decided presentation data. Null costs carry no evidence of a free operation. */
export type StudioPages = ReadonlyPage<z.infer<typeof snapshotPagesSchema>>;
