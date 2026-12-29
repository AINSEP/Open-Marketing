import { z } from "zod";
import { callContextSchema, digestSchema, idSchema, moneySchema, scopeSchema, timeWindowSchema, validTimezone } from "../values/index.js";
import type { CallContext, CallOptions, Outcome } from "../values/index.js";
import { capabilityCatalog, type PluginCapabilityDependencies } from "../capabilities/index.js";

/** Paused/draft deployment evidence; plugin checkpoint extensions remain opaque to core. */
export const campaignMissingItemSchema = z.enum(["image", "link", "ad account"]);

export const campaignDeploymentReceiptSchema = z.looseObject({
  status: z.enum(["acknowledged", "unknown"]), state: z.enum(["paused", "draft"]), entityIds: z.array(idSchema).max(500),
  references: z.union([z.array(idSchema).max(500), z.record(idSchema, idSchema)]).optional(),
});
export type CampaignDeploymentReceipt = z.infer<typeof campaignDeploymentReceiptSchema>;
/** A saved list is selected at a particular revision and displayed on the destination's card. */
export const savedAudienceExclusionSchema = z.strictObject({
  segmentId: idSchema.describe("ID from the workspace saved audiences list."),
  revision: z.int().positive().describe("Revision from the saved audiences list."),
  name: z.string().min(1).max(120).regex(/^[^\r\n]+$/).describe("Exact name from the saved audiences list."),
});
export type SavedAudienceExclusion = z.infer<typeof savedAudienceExclusionSchema>;
export interface CampaignExclusionMembers {
  send(required: { add(input: { emailSha256: string }, options?: CallOptions): Promise<Outcome<void>> }, options?: CallOptions): Promise<Outcome<void>>;
}
/** Shared input for deployCampaignPaused and readCampaignDeployment; the host owns persistence.
 * saved.record is the latest opaque checkpoint, or null before one exists.
 */
export type CampaignDeploymentRequired = {
  context: CallContext; operationId: string; plan: unknown; connectionId: string; accountId: string;
  dependencies: PluginCapabilityDependencies;
  assets?: { readImage(required: { assetId: string; maxBytes: number }, optional?: import("../values/index.js").CallOptions): Promise<Outcome<{ bytes: Uint8Array }>> };
  exclusionMembers?: CampaignExclusionMembers;
  checkpoint(required: { step: string; phase: string; references?: unknown; record?: unknown }): Promise<Outcome<void>>;
  saved: { references: Record<string, string>; record: unknown | null };
};

const positiveMoney = moneySchema.refine(value => value.minorUnits > 0);
const countries = z.array(z.string().regex(/^[A-Z]{2}$/)).min(1).max(20)
  .refine(values => new Set(values).size === values.length);
const localTargeting = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("postal").describe("Target a list of postal codes within one country."), codes: z.array(z.string().trim().min(1).max(20)).min(1).max(200)
    .refine(values => new Set(values).size === values.length).describe("Distinct postal codes for the selected country.") }),
  z.strictObject({ kind: z.literal("radius").describe("Target a circle around a geographic point."), latitude: z.number().min(-90).max(90).describe("Centre latitude in decimal degrees."),
    longitude: z.number().min(-180).max(180).describe("Centre longitude in decimal degrees."), radiusKm: z.number().positive().max(20040).describe("Targeting radius in kilometres.") }),
]);
/** Vendor-neutral ad copy; each ad-network plugin maps callToAction to its own button values. */
export const adCallToActionSchema = z.enum(["learn_more", "shop_now", "sign_up", "contact_us", "book_now", "download", "subscribe", "get_quote"]);
const copyText = ({ max }: { max: number }) => z.string().trim().min(1).max(max);
export const adCopySchema = z.strictObject({
  headline: copyText({ max: 255 }).optional().describe("Headline to show in the ad."), primaryText: copyText({ max: 2200 }).optional().describe("Main ad text."),
  description: copyText({ max: 255 }).optional().describe("Short secondary copy for the ad."), callToAction: adCallToActionSchema.optional().describe("Action the viewer should take from the ad button."),
});
export type AdCallToAction = z.infer<typeof adCallToActionSchema>;
/** An existing form selection from the destination's account-bound form list. */
export const nativeLeadFormSchema = z.strictObject({
  formId: idSchema.describe("Form ID returned by the lead form list."),
  pageId: idSchema.describe("Page or owner ID returned with the form."),
  formName: z.string().min(1).max(500).describe("Exact form name from the form list, verified before creation."),
});
const target = z.strictObject({
  savedAudienceExclusion: savedAudienceExclusionSchema.optional().describe("Saved workspace audience to exclude for this destination. Select from om_audience_segments_list."),
  nativeLeadForm: nativeLeadFormSchema.optional().describe("Existing native form for a leads campaign on a supporting destination."),
  options: z.record(z.string(), z.string()).optional().describe("Optional targeting or placement settings defined by the destination plugin."),
  pluginId: idSchema.describe("Installed ad platform plugin ID."), connectionId: idSchema.describe("Saved integration connection ID."), accountId: idSchema.describe("Ad account ID bound to the connection."), dailyBudget: positiveMoney.optional().describe("Requested daily budget for this account. Give this or lifetimeBudget, never both."),
  lifetimeBudget: positiveMoney.optional().describe("Total budget for the whole flight, on platforms that support it. It can be spent in one day, so it counts in full against the spend cap."),
  expectedExposure: positiveMoney.describe("Projected exposure for this destination over the campaign flight. Equals lifetimeBudget when that is used."),
}).refine(value => (value.dailyBudget === undefined) !== (value.lifetimeBudget === undefined), { message: "Give exactly one of dailyBudget or lifetimeBudget" })
  .refine(value => [value.dailyBudget, value.lifetimeBudget].every(budget => !budget || budget.currency === value.expectedExposure.currency), { message: "Budget and expected exposure must use one currency" });
/** Shared field schemas for local editable drafts and executable campaign intents. */
export const neutralCampaignLaunchFields = z.strictObject({
  schemaVersion: z.literal(2).describe("Version of the vendor-neutral campaign plan."), operationId: idSchema.describe("Stable identifier of the new campaign plan."), name: z.string().trim().min(1).max(200).describe("Name shown in the saved campaign list."),
  objective: z.enum(["traffic", "leads", "sales"]).describe("Primary goal of the campaign."),
  specialCategory: z.enum(["housing", "employment", "financial_services", "politics"]).optional()
    .describe("Set when the ads are about housing, jobs, credit or other financial offers, or elections and social issues. Ad platforms limit targeting for these. Leave out otherwise."),
  schedule: z.strictObject({ window: timeWindowSchema.refine(value => value.end <= 8640000000000000).describe("Start and end of the campaign flight."),
    timezone: z.string().min(1).max(100).refine(value => validTimezone({ value })).describe("IANA time zone for presenting the schedule.") }).describe("Campaign dates and local time zone."),
  audience: z.strictObject({ countries: countries.describe("Country codes for the target audience."), localTargeting: localTargeting.optional().describe("Optional radius or postal-code targeting."),
    ageRange: z.strictObject({ min: z.int().positive().describe("Minimum age in years."), max: z.int().positive().describe("Maximum age in years.") })
      .refine(value => value.min <= value.max, { message: "Minimum age must not exceed maximum age" }).optional().describe("Optional audience age range."),
    gender: z.enum(["female", "male"]).optional().describe("Optional single gender to show the ads to. Leave out to reach everyone."),
    interests: z.array(z.string().trim().min(1).max(80)).min(1).max(10)
      .refine(values => new Set(values.map(value => value.toLowerCase())).size === values.length).optional()
      .describe("Optional distinct interest names exactly as the ad platform spells them. People matching any one are reached."),
    searchTerms: z.array(z.string().trim().min(1).max(80)).min(1).max(50)
      .refine(values => new Set(values.map(value => value.toLowerCase())).size === values.length).optional().describe("Optional distinct search terms for search advertising."),
  }).refine(value => value.localTargeting?.kind !== "postal" || value.countries.length === 1).describe("Audience geography and optional targeting details."),
  ads: z.array(z.strictObject({ creativeId: idSchema, destinationUrl: z.url({ protocol: /^https?$/ }).max(2048), ...adCopySchema.shape })).min(1).max(20)
    .refine(values => new Set(values.map(value => value.creativeId)).size === values.length),
  creativeDigest: digestSchema,
  targets: z.array(target).min(1).max(4)
    .refine(values => new Set(values.map(value => JSON.stringify([value.pluginId, value.connectionId, value.accountId]))).size === values.length),
});
/** V2 intent, never deployment authority. Per-account exposure is not a hard cap or FX conversion.
 * Strict JSON <=64 KiB; each ad carries its explicit HTTP(S) destination and optional neutral copy. No v1 decoder.
 * @example neutralCampaignLaunchSchema.safeParse({ schemaVersion: 2, ...intent })
 */
export const neutralCampaignLaunchSchema = z.preprocess((value, context) => boundLaunchJson({ value, context }),
  neutralCampaignLaunchFields.refine(value => value.objective === "leads" || !value.targets.some(destination => destination.nativeLeadForm),
    { path: ["targets"], message: "Native forms require the leads objective" }));
export type NeutralCampaignLaunch = z.infer<typeof neutralCampaignLaunchSchema>;
/** A saved intent is not evidence of a remotely created campaign. */
export const neutralCampaignRecordSchema = z.strictObject({ scope: scopeSchema, campaignId: idSchema, campaign: neutralCampaignLaunchSchema });
export type NeutralCampaignRecord = z.infer<typeof neutralCampaignRecordSchema>;
export const saveNeutralCampaignSchema = z.strictObject({ context: callContextSchema, campaign: neutralCampaignLaunchSchema });
/** Zod callback adapter bounds JSON before traversal; cycles/oversize reject. O(b) time/space in bytes. */
function boundLaunchJson(required: { value: unknown; context: z.RefinementCtx }): unknown {
  try {
    const json = JSON.stringify(required.value);
    if (json !== undefined && new TextEncoder().encode(json).byteLength <= 65536) return required.value;
  } catch { /* Cycles and non-JSON values are invalid boundary input. */ }
  required.context.addIssue({ code: "custom", message: "Launch must be JSON of at most 64 KiB" });
  return z.NEVER;
}

/** Exact catalog input and server-built approval projection. */
export const campaignActivationInputSchema = z.strictObject({
  campaignId: idSchema.describe('Workspace campaign ID from the saved campaign.'),
  deploymentOperationId: idSchema.describe('Operation ID of the acknowledged paused deployment for this campaign.'),
  budgetIncrease: z.strictObject({
    dailyBudget: positiveMoney.describe('New daily budget in minor currency units.'),
    spendCap: positiveMoney.describe('Maximum verified spend to approve, in the same currency.'),
  }).optional().describe('Exact daily budget increase. Omit to activate the paused campaign at its saved budget.'),
});
export const campaignActivationName = "om_campaign_activate";
export const campaignActivationReviewSchema = capabilityCatalog["campaign.activation-evidence.v1"].output.safeExtend({
  deploymentOperationId: idSchema, pluginId: idSchema, connectionId: idSchema, name: z.string().min(1).max(200),
  draftDigest: digestSchema, budgetEntityId: idSchema.optional(), workspaceDailyCap: moneySchema.nullable(), workspaceDailyRoom: moneySchema.nullable(),
});
