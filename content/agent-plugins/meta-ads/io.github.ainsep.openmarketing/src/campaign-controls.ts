import { z } from "zod";
import { capabilityCatalog } from "@open-marketing/contracts";
import type { CallContext, CallOptions, CapabilityInput, CapabilityOutput, ClockPort, EffectCategory, Outcome, PluginCapability, PluginConfiguration } from "@open-marketing/contracts";
import { digest, failure, parse } from "./boundary.js";
import { encodeCommand, vendorIdSchema } from "./commands.js";
import type { MetaCommand } from "./commands.js";
import { boundContext } from "./evidence.js";
import { adsGraphVersion } from "./instagram-fetch.js";
import type { createConfiguredDispatch } from "./instagram-fetch.js";
import type { MetaInstagramDispatch, MetaInstagramGraphRequest } from "./ports.js";
import { decodeMetaHierarchy } from "./readback.js";
import { activationEffectiveStatus, entitySchema, graphEntitySchema, readActivationEvidence, type Entity } from "./campaign-activation-evidence.js";

type ControlId = "campaign.activate-exact.v1" | "campaign.cut.v1" | "campaign.halt-stop.v1" | "campaign.activation-evidence.v1";
type Controls = { [K in ControlId]: PluginCapability<K> };
type Setup = { configured: ReturnType<typeof createConfiguredDispatch>; clock: ClockPort; billingProof?: string };
type Graph = { configuration: PluginConfiguration; dispatch: MetaInstagramDispatch; context: CallContext; operationId: string; argumentsDigest: string; clock: ClockPort; billingProof?: string };
type Control<K extends ControlId> = Graph & { input: CapabilityInput<K> };

const edgeSchema = z.object({ data: z.array(graphEntitySchema).max(10), paging: z.object({ next: z.string().min(1).max(8192).optional() }).optional() });
const statusFields = "id,account_id,configured_status,effective_status";
const budgetFields = statusFields + ",campaign_id,daily_budget";
const activationFields = { campaigns: statusFields + ",spend_cap,daily_budget,lifetime_budget,is_adset_budget_sharing_enabled,is_budget_schedule_enabled,can_use_spend_cap",
  adsets: budgetFields + ",lifetime_budget,start_time,end_time,is_budget_schedule_enabled", ads: statusFields + ",campaign_id,adset_id" };
const ackSchema = z.object({ success: z.literal(true), error: z.never().optional() });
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
    "campaign.activation-evidence.v1": bindControl({ ...required, id: "campaign.activation-evidence.v1", execute: activationEvidence }),
  };
}

function bindControl<K extends ControlId>(required: Setup & { id: K; execute: (input: Control<K>, options?: CallOptions) => Promise<Outcome<CapabilityOutput<K>>> }): PluginCapability<K> {
  return async (call, options) => {
    const { configured, id, execute, clock, billingProof } = required;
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
      return await execute({ ...configured.value, context: context.value, clock, billingProof, input: input.value as CapabilityInput<K>, operationId, argumentsDigest }, options);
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

/** Read the same guarded account edges for card preparation and the pre-mutation check. */
async function activationEvidence(call: Control<"campaign.activation-evidence.v1">, optional?: CallOptions) {
  return readActivationEvidence({ ...call, accountId: call.configuration.accountId,
    account: () => graph({ call, path: "act_" + call.configuration.accountId, method: "GET", effect: "read",
      parameters: { fields: "id,currency,timezone_name,spend_cap,amount_spent" } }, optional),
    edge: ({ edge }) => activationEdge({ call, edge, campaignIds: [call.input.campaignId] }, optional) });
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

async function hierarchy(required: { call: Graph; entityIds: string[]; targets?: CapabilityOutput<"campaign.activation-evidence.v1">["entities"] }, optional?: CallOptions): Promise<{ complete: boolean; entities: CapabilityOutput<"campaign.activate-exact.v1">["entities"] }> {
  const { call, entityIds } = required;
  const rows: z.infer<typeof entitySchema>[] = [];
  for (const entityId of entityIds) {
    const target = required.targets?.find(entity => entity.entityId === entityId);
    const parent = target && parentField({ kind: target.kind });
    const fields = parent ? statusFields + "," + parent : statusFields;
    const read = await readEntity({ call, entityId, fields }, optional);
    if (read.ok && (!parent || read.value[parent] === target?.parentId)) rows.push(entitySchema.parse(read.value));
  }
  if (rows.length === 0) return { complete: false, entities: [] };
  const check = decodeMetaHierarchy({ input: { complete: true, entities: rows }, accountId: call.configuration.accountId,
    expectedEntityIds: entityIds, observedAt: call.clock.now({}) });
  if (!check.ok) return { complete: false, entities: [] };
  return { complete: check.value.complete, entities: rows.map(row => ({ entityId: row.id, configured: configured({ status: row.configured_status }), effective: activationEffectiveStatus({ status: row.effective_status }) })) };
}

function parentField({ kind }: { kind: CapabilityOutput<"campaign.activation-evidence.v1">["entities"][number]["kind"] }) {
  if (kind === "adset") return "campaign_id";
  if (kind === "ad") return "adset_id";
}

function configured(required: { status?: Entity["configured_status"] }): CapabilityOutput<"campaign.cut.v1">["configured"] {
  if (required.status === "ACTIVE") return "active";
  if (required.status === "PAUSED") return "paused";
  return "other";
}

async function activateExact(call: Control<"campaign.activate-exact.v1">, optional?: CallOptions): Promise<Outcome<CapabilityOutput<"campaign.activate-exact.v1">>> {
  const { entityIds } = call.input;
  const evidence = await activationEvidence({ ...call, input: { campaignId: call.input.campaignId, entityIds } }, optional);
  if (!evidence.ok) return evidence;
  const { entities, materialDigest, configuredBudget, coverage, accountLimit, flightCeiling } = evidence.value;
  if (materialDigest !== call.input.evidenceDigest || configuredBudget.minorUnits !== call.input.maxDailyBudgetMinor
      || coverage.end <= call.clock.now({})
      || accountLimit.room.minorUnits < Math.max(flightCeiling.minorUnits, call.input.minimumAccountRoomMinor)) {
    return failure({ code: "conflict", message: "Meta activation evidence changed before mutation" });
  }
  const budget = call.input.budgetIncrease;
  if (budget) return raiseBudget({ call, budget, evidence: evidence.value }, optional);
  if (entities.some(entity => entity.configured !== "paused")) return failure({ code: "conflict", message: "Meta activation requires a paused hierarchy" });
  return activateHierarchy({ call, entities, entityIds }, optional);
}

async function activateHierarchy(required: { call: Control<"campaign.activate-exact.v1">;
    entities: CapabilityOutput<"campaign.activation-evidence.v1">["entities"]; entityIds: string[] }, optional?: CallOptions): Promise<Outcome<CapabilityOutput<"campaign.activate-exact.v1">>> {
  const { call, entities, entityIds } = required;
  for (const { entityId, kind: entityType } of entities) {
    const ack = await updateEntity({ call, command: { kind: "activate", entityId, entityType }, effect: "ad_spend" }, optional);
    if (!ack) return { ok: true, value: { status: "unknown", entities: [] } };
  }
  const observed = await hierarchy({ call, entityIds, targets: entities }, optional);
  const active = observed.complete && observed.entities.every(row => row.configured === "active");
  return { ok: true, value: { status: active ? "active" : "unknown", entities: observed.entities } };
}

/** Only the verified exact-spend route can increase a single reviewed ad set's budget. */
async function raiseBudget(required: { call: Control<"campaign.activate-exact.v1">;
    budget: NonNullable<CapabilityInput<"campaign.activate-exact.v1">["budgetIncrease"]>;
    evidence: CapabilityOutput<"campaign.activation-evidence.v1"> }, optional?: CallOptions): Promise<Outcome<CapabilityOutput<"campaign.activate-exact.v1">>> {
  const { call, budget: { entityId, dailyBudgetMinor }, evidence } = required;
  const sets = evidence.entities.filter(entity => entity.kind === "adset");
  if (evidence.budgetKind || sets.length !== 1 || sets[0].entityId !== entityId || evidence.configuredBudget.currency !== "USD"
      || dailyBudgetMinor <= evidence.configuredBudget.minorUnits || dailyBudgetMinor > evidence.dailyCeiling.minorUnits)
    return failure({ code: "conflict", message: "Meta budget increase differs from verified spending evidence" });
  const ack = await updateEntity({ call, command: { kind: "set-daily-budget", entityId, entityType: "adset", amountMinor: dailyBudgetMinor }, effect: "ad_spend" }, optional);
  const after = ack ? await readEntity({ call, entityId, fields: budgetFields }, optional) : undefined;
  if (!after?.ok || after.value.campaign_id !== evidence.campaignId || Number(after.value.daily_budget) !== dailyBudgetMinor)
    return { ok: true, value: { status: "unknown", entities: [] } };
  return { ok: true, value: { status: "budget_observed", dailyBudgetMinor, entities: [] } };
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
