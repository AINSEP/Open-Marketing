import { z } from "zod";
import { capabilityCatalog, moneySchema } from "@open-marketing/contracts";
import type { CallContext, CallOptions, CapabilityInput, CapabilityOutput, ClockPort, EffectCategory, Outcome, PluginCapability, PluginConfiguration } from "@open-marketing/contracts";
import { digest, failure, parse } from "./boundary.js";
import { encodeCommand, vendorIdSchema } from "./commands.js";
import type { MetaCommand } from "./commands.js";
import { boundContext } from "./evidence.js";
import { adsGraphVersion } from "./instagram-fetch.js";
import type { createConfiguredDispatch } from "./instagram-fetch.js";
import type { MetaInstagramDispatch, MetaInstagramGraphRequest } from "./ports.js";
import { decodeMetaHierarchy, readbackSchema } from "./readback.js";
import { decimalToMinor } from "./reporting.js";

type ControlId = "campaign.activate-exact.v1" | "campaign.cut.v1" | "campaign.halt-stop.v1" | "campaign.limit-readback.v1";
type Controls = { [K in ControlId]: PluginCapability<K> };
type Setup = { configured: ReturnType<typeof createConfiguredDispatch>; clock: ClockPort };
type Graph = { configuration: PluginConfiguration; dispatch: MetaInstagramDispatch; context: CallContext; operationId: string; argumentsDigest: string; clock: ClockPort };
type Control<K extends ControlId> = Graph & { input: CapabilityInput<K> };

const entitySchema = readbackSchema.shape.entities.element.strip().omit({ spend_cap: true });
const graphEntitySchema = entitySchema.extend({ campaign_id: vendorIdSchema.optional(), adset_id: vendorIdSchema.optional() });
const edgeSchema = z.object({ data: z.array(graphEntitySchema).max(10), paging: z.object({ next: z.string().min(1).max(8192).optional() }).optional() });
type Entity = z.infer<typeof graphEntitySchema>;
type EntityType = "ad" | "adset" | "campaign";
type ActivationTarget = { entityId: string; entityType: EntityType };
const statusFields = "id,account_id,configured_status,effective_status";
const budgetFields = statusFields + ",campaign_id,daily_budget";
const activationFields = { campaigns: statusFields, adsets: budgetFields, ads: statusFields + ",campaign_id,adset_id" };
const ackSchema = z.object({ success: z.literal(true), error: z.never().optional() });
const limitSchema = z.object({ id: z.string().regex(/^act_[1-9][0-9]{0,31}$/), currency: moneySchema.shape.currency,
  spend_cap: z.union([z.string().max(20), z.literal(0)]).nullish(), amount_spent: z.string().max(20).optional() });
const offsetOneCurrencies = ["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"];

/** Graph's currency offset can differ from the ISO exponent used by OM Money. */
export function metaCurrencyExponent(required: { currency: string }): number {
  return offsetOneCurrencies.includes(required.currency) ? 0 : 2;
}

/** Share the existing Graph campaign ID filter across bounded account edges. */
export function campaignIdFilter(required: { ids: readonly string[] }): string {
  return JSON.stringify([{ field: "campaign.id", operator: "IN", value: required.ids }]);
}

/** Bind the live controls to the existing account-scoped dispatch. The host owns all permits.
 * @example createCampaignControlCapabilities({ configured, clock })
 * @complexity O(1) setup, no effects.
 */
export function createCampaignControlCapabilities(required: Setup): Controls {
  return {
    "campaign.activate-exact.v1": bindControl({ ...required, id: "campaign.activate-exact.v1", execute: activateExact }),
    "campaign.cut.v1": bindControl({ ...required, id: "campaign.cut.v1", execute: cut }),
    "campaign.halt-stop.v1": bindControl({ ...required, id: "campaign.halt-stop.v1", execute: haltStop }),
    "campaign.limit-readback.v1": bindControl({ ...required, id: "campaign.limit-readback.v1", execute: limitReadback }),
  };
}

function bindControl<K extends ControlId>(required: Setup & { id: K; execute: (input: Control<K>, options?: CallOptions) => Promise<Outcome<CapabilityOutput<K>>> }): PluginCapability<K> {
  return async (call, options) => {
    const { configured, id, execute, clock } = required;
    if (!configured.ok) return configured;
    try {
      const { scope, connectionId, accountId } = configured.value.configuration;
      const context = boundContext({ binding: { scope, connectionId, accountId }, call });
      if (!context.ok) return context;
      const input = parse<CapabilityInput<ControlId>>({ schema: capabilityCatalog[id].input, input: call.input });
      if (!input.ok) return input;
      const operationId = "operationId" in input.value ? input.value.operationId : context.value.correlationId;
      const argumentsDigest = "argumentsDigest" in input.value ? input.value.argumentsDigest : digest({ value: input.value });
      // The same catalog ID selects the parser and the typed handler.
      return await execute({ ...configured.value, context: context.value, clock, input: input.value as CapabilityInput<K>, operationId, argumentsDigest }, options);
    } catch { return failure({ code: "unavailable", message: "Meta campaign control unavailable" }); }
  };
}

async function graph(required: { call: Graph; path: string; method: MetaInstagramGraphRequest["method"]; effect: EffectCategory; parameters: MetaInstagramGraphRequest["parameters"] }, optional?: CallOptions): Promise<Outcome<unknown>> {
  const { call, path, method, effect, parameters } = required;
  const { operationId, argumentsDigest, context, configuration, dispatch } = call;
  const { connectionId, accountId } = configuration;
  return dispatch({ context, operationId, connectionId, timeoutMs: 15000,
    effect: { operationId, connectionId, accountId, effects: [effect], argumentsDigest, moneyExposure: null, requiredLimit: null },
    request: { method, endpoint: `https://graph.facebook.com/${adsGraphVersion}/${path}`, parameters },
  }, optional);
}

async function readEntity(required: { call: Graph; entityId: string; fields: string }, optional?: CallOptions): Promise<Outcome<Entity>> {
  const { call, entityId, fields } = required;
  if (!vendorIdSchema.safeParse(entityId).success) return failure({ code: "invalid_input", message: "Invalid Meta entity ID" });
  const response = await graph({ call, path: entityId, method: "GET", effect: "read", parameters: { fields } }, optional);
  if (!response.ok) return response;
  const entity = parse({ schema: graphEntitySchema, input: response.value });
  if (!entity.ok) return entity;
  if (entity.value.id !== entityId || entity.value.account_id !== call.configuration.accountId) return failure({ code: "forbidden", message: "Meta entity outside the requested account or ID" });
  return entity;
}

function inactiveEntity(required: { entity: Entity }): boolean {
  const { configured_status, effective_status } = required.entity;
  return [configured_status, effective_status].some(status => status === "ARCHIVED" || status === "DELETED");
}

async function activationEdge(required: { call: Graph; edge: keyof typeof activationFields; campaignIds: string[] }, optional?: CallOptions): Promise<Outcome<Entity[]>> {
  const { call, edge, campaignIds } = required;
  const accountId = call.configuration.accountId;
  const response = await graph({ call, path: `act_${accountId}/${edge}`, method: "GET", effect: "read",
    parameters: { fields: activationFields[edge], filtering: campaignIdFilter({ ids: campaignIds }), limit: "10" } }, optional);
  if (!response.ok) return response;
  const page = parse({ schema: edgeSchema, input: response.value });
  if (!page.ok) return page;
  const { data, paging } = page.value;
  if (paging?.next) return failure({ code: "conflict", message: "Meta activation hierarchy exceeds the reviewed entities" });
  if (data.some(row => row.account_id !== accountId || !campaignIds.includes(edge === "campaigns" ? row.id : row.campaign_id ?? ""))) {
    return failure({ code: "forbidden", message: "Meta activation entity outside the reviewed campaign or account" });
  }
  return { ok: true, value: data };
}

/** Read bounded, typed account edges before the first write. A parent can only activate its reviewed hierarchy. */
async function activationTargets(call: Control<"campaign.activate-exact.v1">, optional?: CallOptions): Promise<Outcome<ActivationTarget[]>> {
  const { entityIds, maxDailyBudgetMinor } = call.input;
  const ids = encodeCommand({ input: { kind: "read-entities", entityIds }, accountId: call.configuration.accountId });
  if (!ids.ok) return ids;
  const campaigns = await activationEdge({ call, edge: "campaigns", campaignIds: entityIds }, optional);
  if (!campaigns.ok) return campaigns;
  if (campaigns.value.length !== 1) return failure({ code: "conflict", message: "Review exactly one existing Meta campaign" });
  const campaign = campaigns.value[0];
  const campaignIds = [campaign.id];
  const sets = await activationEdge({ call, edge: "adsets", campaignIds }, optional);
  if (!sets.ok) return sets;
  const ads = await activationEdge({ call, edge: "ads", campaignIds }, optional);
  if (!ads.ok) return ads;
  const valid = validateActivation({ campaign, sets: sets.value, ads: ads.value, entityIds, maxDailyBudgetMinor });
  if (!valid.ok) return valid;
  return { ok: true, value: [
    ...ads.value.map(({ id }): ActivationTarget => ({ entityId: id, entityType: "ad" })),
    ...sets.value.map(({ id }): ActivationTarget => ({ entityId: id, entityType: "adset" })),
    { entityId: campaign.id, entityType: "campaign" },
  ] };
}

function validateActivation(required: { campaign: Entity; sets: Entity[]; ads: Entity[]; entityIds: string[]; maxDailyBudgetMinor: number }): Outcome<void> {
  const { campaign, sets, ads, entityIds, maxDailyBudgetMinor } = required;
  const rows = [campaign, ...sets, ...ads];
  const found = new Set(rows.map(row => row.id));
  if (rows.length !== entityIds.length || entityIds.some(id => !found.has(id)) || rows.some(entity => inactiveEntity({ entity }))) {
    return failure({ code: "conflict", message: "Meta activation hierarchy differs from the reviewed entities" });
  }
  const setIds = new Set(sets.map(row => row.id));
  if (ads.some(row => !setIds.has(row.adset_id ?? ""))) return failure({ code: "conflict", message: "Meta ad outside the reviewed ad sets" });
  if (sets.some(row => !(Number(row.daily_budget) > 0 && Number(row.daily_budget) <= maxDailyBudgetMinor))) {
    return failure({ code: "conflict", message: "Meta ad set daily budget is missing or outside the reviewed limit" });
  }
  return { ok: true, value: undefined };
}

/** The Graph node supplies identity; send only the mutation field from the closed command payload. */
async function updateEntity(required: { call: Graph; command: Extract<MetaCommand, { kind: "activate" | "set-daily-budget" }>; effect: "ad_spend" | "write" }, optional?: CallOptions): Promise<boolean> {
  const { call, command, effect } = required;
  const encoded = encodeCommand({ input: command, accountId: call.configuration.accountId });
  if (!encoded.ok) return false;
  const parameters: MetaInstagramGraphRequest["parameters"] = command.kind === "activate" ? { status: String(encoded.value.arguments.status) }
    : { daily_budget: String(encoded.value.arguments.daily_budget) };
  return post({ call, entityId: command.entityId, effect, parameters }, optional);
}

async function post(required: { call: Graph; entityId: string; effect: "ad_spend" | "write" | "halt_stop"; parameters: MetaInstagramGraphRequest["parameters"] }, optional?: CallOptions): Promise<boolean> {
  const response = await graph({ ...required, path: required.entityId, method: "POST" }, optional);
  return response.ok && ackSchema.safeParse(response.value).success;
}

async function hierarchy(required: { call: Graph; entityIds: string[] }, optional?: CallOptions): Promise<{ complete: boolean; entities: CapabilityOutput<"campaign.activate-exact.v1">["entities"] }> {
  const { call, entityIds } = required;
  const rows: z.infer<typeof entitySchema>[] = [];
  for (const entityId of entityIds) {
    const read = await readEntity({ call, entityId, fields: statusFields }, optional);
    if (read.ok) rows.push(entitySchema.parse(read.value));
  }
  if (rows.length === 0) return { complete: false, entities: [] };
  const check = decodeMetaHierarchy({ input: { complete: true, entities: rows }, accountId: call.configuration.accountId,
    expectedEntityIds: entityIds, observedAt: call.clock.now({}) });
  if (!check.ok) return { complete: false, entities: [] };
  return { complete: check.value.complete, entities: rows.map(row => ({ entityId: row.id, configured: configured({ status: row.configured_status }), effective: row.effective_status })) };
}

function configured(required: { status?: Entity["configured_status"] }): CapabilityOutput<"campaign.cut.v1">["configured"] {
  if (required.status === "ACTIVE") return "active";
  if (required.status === "PAUSED") return "paused";
  return "other";
}

async function activateExact(call: Control<"campaign.activate-exact.v1">, optional?: CallOptions): Promise<Outcome<CapabilityOutput<"campaign.activate-exact.v1">>> {
  const { entityIds } = call.input;
  const targets = await activationTargets(call, optional);
  if (!targets.ok) return targets;
  for (const target of targets.value) {
    const ack = await updateEntity({ call, command: { kind: "activate", ...target }, effect: "ad_spend" }, optional);
    if (!ack) return { ok: true, value: { status: "unknown", entities: [] } };
  }
  const observed = await hierarchy({ call, entityIds }, optional);
  const active = observed.complete && observed.entities.every(row => row.configured === "active");
  return { ok: true, value: { status: active ? "active" : "unknown", entities: observed.entities } };
}

async function cut(call: Control<"campaign.cut.v1">, optional?: CallOptions): Promise<Outcome<CapabilityOutput<"campaign.cut.v1">>> {
  const { input } = call;
  const { entityId, action } = input;
  const lower = action === "lower_daily_budget";
  const fields = lower ? budgetFields : statusFields;
  const before = await readEntity({ call, entityId, fields }, optional);
  if (!before.ok) return before;
  if (lower && !canLower({ entity: before.value, dailyBudgetMinor: input.dailyBudgetMinor })) {
    return failure({ code: "conflict", message: "Meta cut requires a strictly lower ad set daily budget" });
  }
  const ack = lower
    ? await updateEntity({ call, command: { kind: "set-daily-budget", entityId, entityType: "adset", amountMinor: input.dailyBudgetMinor }, effect: "write" }, optional)
    : await post({ call, entityId, effect: "write", parameters: { status: "PAUSED" } }, optional);
  const after = ack ? await readEntity({ call, entityId, fields }, optional) : undefined;
  return { ok: true, value: cutObservation({ input, entity: after?.ok ? after.value : undefined }) };
}

function cutObservation(required: { input: CapabilityInput<"campaign.cut.v1">; entity?: Entity }): CapabilityOutput<"campaign.cut.v1"> {
  const { input, entity } = required;
  const state = configured({ status: entity?.configured_status });
  if (input.action === "pause") return { status: state === "paused" ? "observed" : "unknown", configured: state };
  const dailyBudgetMinor = entity?.daily_budget === undefined ? undefined : Number(entity.daily_budget);
  const status = dailyBudgetMinor === input.dailyBudgetMinor ? "observed" : "unknown";
  return { status, configured: state, ...(dailyBudgetMinor === undefined ? {} : { dailyBudgetMinor }) };
}

function canLower(required: { entity: Entity; dailyBudgetMinor: number }): boolean {
  // An ad set exposes both campaign_id and daily_budget on the same node.
  return required.entity.campaign_id !== undefined && !inactiveEntity({ entity: required.entity })
    && required.dailyBudgetMinor < Number(required.entity.daily_budget);
}

async function haltStop(call: Control<"campaign.halt-stop.v1">, optional?: CallOptions): Promise<Outcome<CapabilityOutput<"campaign.halt-stop.v1">>> {
  const { input, configuration } = call;
  const { adAccountId, entityIds, action } = input;
  if (!haltBindingMatches({ input, configuration })) return failure({ code: "forbidden", message: "Meta stop binding mismatch" });
  // Keep the exact stop.ts argument digest; the host checks the permit and expiry at egress.
  if (digest({ value: { adAccountId, entityIds, action } }) !== input.argumentsDigest) return failure({ code: "conflict", message: "Meta stop arguments changed" });
  const valid = encodeCommand({ input: { kind: "read-entities", entityIds }, accountId: adAccountId });
  if (!valid.ok) return valid;
  for (const entityId of entityIds) {
    const ack = await post({ call, entityId, effect: "halt_stop", parameters: { status: "PAUSED" } }, optional);
    if (!ack) return { ok: true, value: { status: "unknown", entityIds } };
  }
  const observed = await hierarchy({ call, entityIds }, optional);
  const stopped = observed.complete && observed.entities.every(row => row.configured === "paused");
  return { ok: true, value: { status: stopped ? "stopped" : "unknown", entityIds } };
}

function haltBindingMatches(required: { input: CapabilityInput<"campaign.halt-stop.v1">; configuration: PluginConfiguration }): boolean {
  const { input, configuration } = required;
  return input.adAccountId === configuration.accountId && input.connectionId === configuration.connectionId && input.pluginDigest === configuration.pluginDigest
    && input.scope.ownerId === configuration.scope.ownerId && input.scope.workspaceId === configuration.scope.workspaceId;
}

async function limitReadback(call: Control<"campaign.limit-readback.v1">, optional?: CallOptions): Promise<Outcome<CapabilityOutput<"campaign.limit-readback.v1">>> {
  const { accountId } = call.configuration;
  const path = "act_" + accountId;
  const response = await graph({ call, path, method: "GET", effect: "read", parameters: { fields: "id,spend_cap,amount_spent,currency" } }, optional);
  if (!response.ok) return response;
  const read = parse({ schema: limitSchema, input: response.value });
  if (!read.ok) return read;
  const { id, currency, spend_cap, amount_spent } = read.value;
  if (id !== path) return failure({ code: "forbidden", message: "Meta spending limit outside the requested account" });
  if (!spend_cap || spend_cap === "0") return failure({ code: "unavailable", message: "Set an account spending limit in Meta Ads Manager before activating" });
  const remaining = remainingLimit({ cap: spend_cap, spent: amount_spent, currency });
  if (!remaining.ok) return remaining;
  const observedAt = call.clock.now({});
  return parse({ schema: capabilityCatalog["campaign.limit-readback.v1"].output, input: {
    evidenceId: digest({ value: [accountId, spend_cap, currency] }), amount: { minorUnits: remaining.value, currency },
    semantics: "hard_limit", observedAt, window: { start: observedAt, end: observedAt + 400 * 86400000 },
  } });
}

/** Graph returns account amounts in its basic unit. Convert the remaining amount into ISO minor units. */
function remainingLimit(required: { cap: string; spent?: string; currency: string }): Outcome<number> {
  const { cap, spent, currency } = required;
  const limit = decimalToMinor({ amount: cap, exponent: 0 });
  const used = decimalToMinor({ amount: spent ?? "", exponent: 0 });
  if (!limit.ok) return limit;
  if (!used.ok) return used;
  if (used.value >= limit.value) return failure({ code: "unavailable", message: "No spending limit remains on this Meta account" });
  const isoExponent = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const exponent = isoExponent - metaCurrencyExponent({ currency });
  const scaled = decimalToMinor({ amount: String(limit.value - used.value), exponent: Math.max(0, exponent) });
  if (!scaled.ok) return scaled;
  const amount = Math.floor(scaled.value / 10 ** Math.max(0, -exponent));
  if (amount === 0) return failure({ code: "unavailable", message: "No spending limit remains on this Meta account" });
  return { ok: true, value: amount };
}
