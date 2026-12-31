import { z } from "zod";
import { array, bool, currency, date, epoch, id, micros, numericId, object, status, text } from "./schema.ts";
import type { Schema } from "./schema.ts";
import type { ToolName } from "./tool-name.ts";

const headlines = z.array(z.string().min(1).max(30)).min(3).max(15).describe("Headlines for a responsive search ad.");
const descriptions = z.array(z.string().min(1).max(90)).min(2).max(4).describe("Description lines for a responsive search ad.");
const finalUrl = z.string().min(8).max(2048).regex(/^https:\/\//).describe("HTTPS landing page for the search ad.");

/** Immutable exact Search plan; root RSA plus up to two additional ads. Singletons omit additionalAds. */
export const campaignDeploymentPlanSchema = z.strictObject({
  name: z.string().min(1).max(256).describe("Campaign name shown in Google Ads."), currency: z.string().max(3).regex(/^[A-Z]{3}$/).describe("Currency of the selected Google Ads customer."),
  averageDailyBudgetMicros: z.string().min(1).max(18).regex(/^[1-9][0-9]*$/).optional().describe("Average daily budget in account-currency micros."),
  totalAmountMicros: z.string().max(18).regex(/^[1-9][0-9]*$/).optional().describe("Lifetime budget in account-currency micros."),
  gender: z.enum(["male", "female"]).optional().describe("Gender to target. Omit to leave gender targeting unrestricted."),
  nativeLeadForm: z.strictObject({
    pageId: z.string().regex(/^[0-9]{10}$/).describe("Ten-digit customer ID of the account that owns the form."),
    formId: z.string().regex(/^[1-9][0-9]{0,18}$/).describe("Asset ID of the selected lead form."),
    formName: z.string().min(1).max(500).describe("Exact form name from the selected asset, or its headline when unnamed."),
  }).optional().describe("Existing lead form to attach to a campaign with the leads objective."),
  objective: z.enum(["leads", "sales"]).optional().describe("Optional conversion optimization objective."),
  conversionGoalDigest: z.string().length(64).regex(/^[a-f0-9]{64}$/).optional().describe("Digest of the verified Google conversion goal evidence."),
  cpcBidMicros: z.string().min(1).max(18).regex(/^[1-9][0-9]*$/).optional().describe("Optional CPC bid in account-currency micros."),
  startsAt: z.int().min(0).max(4102444800000).describe("Start time in epoch milliseconds."), endsAt: z.int().min(0).max(4102444800000).describe("End time in epoch milliseconds."),
  geoTargetIds: z.array(z.string().min(1).max(19).regex(/^[1-9][0-9]*$/)).min(0).max(200).describe("Geo target IDs verified for Google Ads."),
  proximity: z.strictObject({
    latitudeMicroDegrees: z.int().min(-90000000).max(90000000).describe("Centre latitude in millionths of a degree."),
    longitudeMicroDegrees: z.int().min(-180000000).max(180000000).describe("Centre longitude in millionths of a degree."),
    radiusKm: z.number().positive().max(20040).describe("Target radius in kilometres."),
  }).optional().describe("Optional radius around a location."),
  keywords: z.array(z.strictObject({ text: z.string().min(1).max(80).describe("Search keyword text."), matchType: z.enum(["EXACT", "PHRASE"]).describe("How the search term must match.") })).min(1).max(50).describe("Keywords for this Search plan."),
  headlines, descriptions, finalUrl,
  additionalAds: z.array(z.strictObject({ headlines, descriptions, finalUrl })).min(1).max(2).optional().describe("Other responsive search ads in the campaign."),
  euPoliticalAdvertising: z.enum(["CONTAINS_EU_POLITICAL_ADVERTISING", "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING"]).describe("Required declaration about EU political advertising."),
});
/** Input JSON projection uses only the existing local matcher's validation keywords.
 * $schema is an annotation; no unions, formats, refs or executable refinements.
 */
export const planSchema = z.toJSONSchema(campaignDeploymentPlanSchema, { io: "input" }) as Schema;
const campaignInput = z.strictObject({ campaignId: z.string().min(1).max(19).regex(/^[1-9][0-9]*$/).describe("Google Search campaign ID in the connected customer account.") });
const reportDate = z.string().max(10).regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
/** Closed fixed-ABI inputs; the host supplies operationId outside model input.
 * Conversion upload and halt permits remain backend-only. */
export const toolInputSchemas = {
  list_accounts: z.strictObject({}), read_campaign: campaignInput, read_budget: campaignInput,
  report: z.strictObject({ startDate: reportDate.describe("First account-local report date."), endDate: reportDate.describe("Last requested account-local report date.") }),
  create_paused: z.strictObject({ plan: campaignDeploymentPlanSchema.describe("Complete reviewed plan for the paused Search campaign.") }),
  activate: campaignInput,
  set_budget: campaignInput.extend({ averageDailyBudgetMicros: z.string().min(1).max(18).regex(/^[1-9][0-9]*$/).describe("Average daily budget in account-currency micros.") }),
  pause: campaignInput, reconcile: z.strictObject({}),
} satisfies Record<ToolName, z.ZodObject>;
/** Legacy invocation keeps operationId in arguments until vendor-neutral A3. */
export const toolSchemas = Object.fromEntries(Object.entries(toolInputSchemas).map(([name, schema]) =>
  [name, z.toJSONSchema(schema.extend({ operationId: z.string().min(1).max(256) }), { io: "input" }) as Schema],
)) as Record<ToolName, Schema>;
/** Sanitized hierarchy projection; provider taint is discarded before this parse. */
export const hierarchySchema = object({ properties: {
  customerId: numericId, campaignId: numericId, budgetId: numericId, name: text,
  currency, timezone: text, testAccount: bool, status, channel: { type: "string", enum: ["SEARCH"] },
  searchPartners: bool, displayNetwork: bool, averageDailyBudgetMicros: micros, totalAmountMicros: micros, sharedBudget: bool,
  period: { type: "string", enum: ["DAILY", "CUSTOM_PERIOD"] }, startsAt: epoch, endsAt: epoch,
  childIds: array({ items: { ...id, pattern: "^(group:[1-9][0-9]{0,18}|(ad|keyword):[1-9][0-9]{0,18}~[1-9][0-9]{0,18})$" }, min: 3, max: 100 }),
  childStatuses: array({ items: status, min: 3, max: 100 }), observedAt: epoch,
  planDigest: { type: "string", pattern: "^[a-f0-9]{64}$", maxLength: 64 },
}, optional: ["averageDailyBudgetMicros", "totalAmountMicros"] });
export const bindingSchema = object({ properties: {
  scope: object({ properties: { ownerId: id, workspaceId: id } }), connectionId: id, customerId: { ...numericId, minLength: 10, maxLength: 10 },
  currency, timezone: text, mode: { type: "string", enum: ["sandbox", "read_only", "production"] },
  pluginDigest: { type: "string", pattern: "^[a-f0-9]{64}$", maxLength: 64 },
  schemaFingerprint: { type: "string", pattern: "^[a-f0-9]{64}$", maxLength: 64 },
} });
/** Transport consumes only selected identity, never write authority or fabricated account facts. */
export const transportBindingSchema = object({ properties: {
  scope: bindingSchema.properties!.scope, connectionId: id, customerId: bindingSchema.properties!.customerId,
} });
export const contextSchema = object({ properties: {
  scope: object({ properties: { ownerId: id, workspaceId: id } }),
  principal: object({ properties: { kind: { type: "string", enum: ["service"] }, serviceId: id } }),
  correlationId: id, traceId: id, runId: id,
}, optional: ["runId"] });
export const billingSchema = object({ properties: {
  evidenceId: id, observedAt: epoch, localDate: date, historyComplete: bool,
  highestBudgetTodayMicros: micros, monthToDateBilledMicros: { ...micros, pattern: "^[0-9]+$" },
  remainingDaysIncludingToday: { type: "integer", minimum: 1, maximum: 31 }, productionVerified: bool,
} });
const receiptSchema = object({ properties: {
  operationId: id, status: { type: "string", enum: ["acknowledged", "unknown"] }, campaignId: numericId, hierarchy: hierarchySchema, requestId: id,
  references: array({ items: { type: "string", maxLength: 256, pattern: "^customers/[0-9]{10}/(campaignBudgets|campaigns|adGroups|campaignCriteria|adGroupCriteria|adGroupAds)/[1-9][0-9]*(~[1-9][0-9]*)?$" }, min: 0, max: 256 }),
}, optional: ["campaignId", "hierarchy", "requestId", "references"] });
/** Local MCP results are parsed again; plugin replies remain tainted at the host edge. */
export const resultSchemas: Record<ToolName, Schema> = {
  list_accounts: object({ properties: { customerId: { ...numericId, minLength: 10, maxLength: 10 }, currency, timezone: text, testAccount: bool } }),
  read_campaign: hierarchySchema, read_budget: hierarchySchema,
  create_paused: receiptSchema, activate: receiptSchema, set_budget: receiptSchema, pause: receiptSchema, reconcile: receiptSchema,
  report: object({ properties: {
    accountId: numericId, currency, timezone: text, retrievedAt: epoch,
    costSemantics: { type: "string", enum: ["served_cost_not_billed_cost"] },
    items: array({ items: object({ properties: {
      date, costMicros: { type: "string", pattern: "^[0-9]{1,18}$", maxLength: 18 },
      clicks: { type: "string", pattern: "^[0-9]{1,18}$", maxLength: 18 },
      impressions: { type: "string", pattern: "^[0-9]{1,18}$", maxLength: 18 },
    } }), min: 0, max: 100 }),
  } }),
};
