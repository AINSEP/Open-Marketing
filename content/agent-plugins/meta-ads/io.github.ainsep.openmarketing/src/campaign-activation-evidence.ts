import { z } from "zod";
import { capabilityCatalog, digestSchema, moneySchema, timeWindowSchema, type CapabilityInput, type CapabilityOutput, type ClockPort, type Outcome } from "@open-marketing/contracts";
import { digest, failure, parse } from "./boundary.js";
import { vendorIdSchema } from "./commands.js";
import { readbackSchema } from "./readback.js";
import { metaCurrencyExponent } from "./reporting.js";
import { adsGraphVersion } from "./instagram-fetch.js";

export const entitySchema = readbackSchema.shape.entities.element.strip().omit({ spend_cap: true });
export const graphEntitySchema = entitySchema.extend({ campaign_id: vendorIdSchema.optional(), adset_id: vendorIdSchema.optional(),
  spend_cap: z.string().max(20).optional(), lifetime_budget: z.string().max(20).optional(),
  start_time: z.string().max(40).optional(), end_time: z.string().max(40).optional(), is_adset_budget_sharing_enabled: z.boolean().optional(),
  is_budget_schedule_enabled: z.boolean().optional(), can_use_spend_cap: z.boolean().optional(),
});
export type Entity = z.infer<typeof graphEntitySchema>;

type Evidence = CapabilityOutput<"campaign.activation-evidence.v1">;
type Edge = "campaigns" | "adsets" | "ads";
const units = z.string().regex(/^(0|[1-9]\d{0,17})$/).transform(value => BigInt(value));
const accountSchema = z.object({ id: z.string().max(36), currency: moneySchema.shape.currency, timezone_name: z.string().max(100),
  spend_cap: units, amount_spent: units });
const finiteTime = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:?\d\d)$/).transform(value => Date.parse(value));
const schedule = z.object({ start_time: finiteTime, end_time: finiteTime }).transform(value => ({ start: value.start_time, end: value.end_time })).pipe(timeWindowSchema);
const unavailable = () => failure<never>({ code: "unavailable", message: "Meta activation requires verified campaign billing and a fixed finite schedule" });

/** Read one exact hierarchy and separately observe its account counter. At most four bounded reads. */
export async function readActivationEvidence(required: { input: CapabilityInput<"campaign.activation-evidence.v1">; accountId: string;
  billingProof?: string; clock: ClockPort; account(): Promise<Outcome<unknown>>; edge(input: { edge: Edge }): Promise<Outcome<Entity[]>> }): Promise<Outcome<Evidence>> {
  if (!digestSchema.safeParse(required.billingProof).success) return unavailable();
  const campaigns = await required.edge({ edge: "campaigns" });
  if (!campaigns.ok) return campaigns;
  const [campaign] = campaigns.value;
  if (campaigns.value.length !== 1 || campaign.id !== required.input.campaignId) return unavailable();
  const sets = await required.edge({ edge: "adsets" });
  if (!sets.ok) return sets;
  const ads = await required.edge({ edge: "ads" });
  if (!ads.ok) return ads;
  const account = await required.account();
  if (!account.ok) return account;
  return spendingEvidence({ ...required, campaign, sets: sets.value, ads: ads.value, account: account.value });
}

function spendingEvidence(required: { input: CapabilityInput<"campaign.activation-evidence.v1">; accountId: string; billingProof?: string;
  clock: ClockPort; campaign: Entity; sets: Entity[]; ads: Entity[]; account: unknown }): Outcome<Evidence> {
  const { campaign, sets, ads, accountId } = required;
  const account = accountSchema.safeParse(required.account);
  const entities = exactHierarchy({ campaign, sets, ads, entityIds: required.input.entityIds });
  const cap = units.safeParse(campaign.spend_cap);
  if (!entities || !cap.success || !account.success || account.data.id !== "act_" + accountId || campaign.can_use_spend_cap !== true) return unavailable();
  const { currency, timezone_name: timezone, spend_cap, amount_spent } = account.data;
  const budget = fixedBudget({ campaign, sets, currency });
  if (!budget || amount_spent > spend_cap) return unavailable();
  const dailyCeiling = money({ amount: cap.data, currency, roundUp: true });
  const accountCap = money({ amount: spend_cap, currency, roundUp: true });
  const material = { accountId, campaignId: campaign.id, timezone, coverage: budget.coverage, configuredBudget: budget.configuredBudget,
    dailyCeiling, flightCeiling: dailyCeiling, ...(budget.budgetKind && { budgetKind: budget.budgetKind }) };
  const materialDigest = digest({ value: { ...material, accountCap, billingProof: required.billingProof, version: adsGraphVersion, budgets: budget.budgets,
    entities: entities.map(({ effective: _effective, ...entity }) => entity) } });
  const accountLimit = { scope: "account", semantics: "resettable_cumulative", cap: accountCap,
    room: money({ amount: spend_cap - amount_spent, currency, roundUp: false }), observedAt: required.clock.now({}) };
  return parse({ schema: capabilityCatalog["campaign.activation-evidence.v1"].output, input: { ...material, entities, accountLimit, materialDigest } });
}

function exactHierarchy(required: { campaign: Entity; sets: Entity[]; ads: Entity[]; entityIds: string[] }): Evidence["entities"] | undefined {
  const { campaign, sets, ads, entityIds } = required;
  const setIds = new Set(sets.map(row => row.id));
  const rows = [...ads, ...sets, campaign];
  const found = new Set(rows.map(row => row.id));
  if (!sets.length || !ads.length || rows.length !== entityIds.length || entityIds.some(id => !found.has(id))) return;
  if (ads.some(row => !setIds.has(row.adset_id ?? "")) || rows.some(row => row.configured_status !== campaign.configured_status)) return;
  if (!["PAUSED", "ACTIVE"].includes(campaign.configured_status) || rows.some(row => ["ARCHIVED", "DELETED"].includes(row.effective_status))) return;
  const toEntity = ({ row, kind, parentId }: { row: Entity; kind: Evidence["entities"][number]["kind"]; parentId: string | null }) => ({
    entityId: row.id, kind, parentId, configured: row.configured_status === "PAUSED" ? "paused" as const : "active" as const, effective: activationEffectiveStatus({ status: row.effective_status }),
  });
  const order = ({ rows }: { rows: Entity[] }) => rows.slice().sort((left, right) => left.id.localeCompare(right.id));
  return [...order({ rows: ads }).map(row => toEntity({ row, kind: "ad", parentId: row.adset_id! })),
    ...order({ rows: sets }).map(row => toEntity({ row, kind: "adset", parentId: campaign.id })),
    toEntity({ row: campaign, kind: "campaign", parentId: null })];
}

function fixedBudget(required: { campaign: Entity; sets: Entity[]; currency: string }) {
  const { campaign, sets, currency } = required;
  if (!unsetBudget({ row: campaign }) || campaign.is_adset_budget_sharing_enabled !== false) return;
  const expected = schedule.safeParse(sets[0]);
  if (!expected.success) return;
  const budgets: [string, string][] = [];
  let total = 0n;
  const budgetKind = sets.every(set => isUnset({ value: set.daily_budget })) ? "lifetime" as const : undefined;
  for (const set of sets) {
    const amount = fixedSetBudget({ set, budgetKind, coverage: expected.data });
    if (amount === undefined) return;
    budgets.push([set.id, String(amount)]);
    total += amount;
  }
  const configuredBudget = money({ amount: total, currency, roundUp: true });
  if (configuredBudget.minorUnits !== money({ amount: total, currency, roundUp: false }).minorUnits) return;
  return { budgets: budgets.sort(), coverage: expected.data, configuredBudget, budgetKind };
}

/** One positive amount of the shared kind on the shared flight, with no budget schedule. */
function fixedSetBudget({ set, budgetKind, coverage }: { set: Entity; budgetKind?: "lifetime"; coverage: { start: unknown; end: unknown } }): bigint | undefined {
  const window = schedule.safeParse(set);
  const amount = units.safeParse(budgetKind ? set.lifetime_budget : set.daily_budget);
  const other = budgetKind ? set.daily_budget : set.lifetime_budget;
  if (!window.success || !amount.success || amount.data === 0n || set.is_budget_schedule_enabled !== false || !isUnset({ value: other })) return;
  if (window.data.start !== coverage.start || window.data.end !== coverage.end) return;
  return amount.data;
}

function unsetBudget({ row }: { row: Entity }): boolean {
  return row.is_budget_schedule_enabled === false && isUnset({ value: row.lifetime_budget }) && isUnset({ value: row.daily_budget });
}

function isUnset({ value }: { value: string | undefined }): boolean {
  return value === undefined || value === "0";
}

/** Use exact integer arithmetic. The contract rejects out-of-range results before they can authorize spend. */
function money({ amount, currency, roundUp }: { amount: bigint; currency: string; roundUp: boolean }) {
  const exponent = (new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2) - metaCurrencyExponent({ currency });
  const divisor = 10n ** BigInt(Math.max(0, -exponent));
  const scaled = amount * 10n ** BigInt(Math.max(0, exponent));
  return { currency, minorUnits: Number((scaled + (roundUp ? divisor - 1n : 0n)) / divisor) };
}

/** Inspect the actual native request using the plugin's closed Graph mutation codec. */
export function decodeActivationMutation({ url, init }: { url: Parameters<typeof fetch>[0]; init: RequestInit }) {
  const prefix = "https://graph.facebook.com/" + adsGraphVersion + "/";
  const href = String(url);
  const match = href.startsWith(prefix) && /^([1-9][0-9]{0,31})$/.exec(href.slice(prefix.length));
  if (init.method !== "POST" || init.redirect !== "error" || !match) return;
  const entityId = match[1];
  if (init.body === "status=ACTIVE") return { action: "activate" as const, entityId };
  const budget = typeof init.body === "string" && /^daily_budget=([1-9][0-9]*)$/.exec(init.body);
  if (budget && Number.isSafeInteger(Number(budget[1]))) return { action: "raise_daily_budget" as const, entityId, dailyBudgetMinor: Number(budget[1]) };
}

/** Report bounded configured/effective facts without forwarding provider-supplied prose. */
export function activationEffectiveStatus({ status }: { status: string }): string {
  const known = ["ACTIVE", "PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "PENDING_REVIEW", "DISAPPROVED",
    "DELETED", "ARCHIVED", "IN_PROCESS", "WITH_ISSUES", "PREAPPROVED", "PENDING_BILLING_INFO"];
  return known.includes(status) ? status : "UNKNOWN";
}
