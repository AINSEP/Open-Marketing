import type { CallContext, GenerationCostQuote, Outcome, Money } from "@open-marketing/contracts";
import { idSchema, moneyExposureSchema } from "@open-marketing/contracts";
import type { SafetyRepoPort, SafetyCalendarPort } from "./ports.js";
import type { AdSpendCap, CutMandate, DispatchPermit, DispatchAdmission, EffectRequest, FrozenDispatchRequest, FrozenGenerationRequest, GenerationReservation, SafetySnapshot } from "./types.js";
import type { RepositoryDependencies, ReservationRecord, SafetyState, StateStore } from "./state.js";
import { activeCycle, appendJournal, assessInState, generationUsage, recordKey, sameGeneration, settleInState, validTimezone } from "./state.js";
import { allowanceEditSchema, dispatchRequestSchema, failure, generationAssessmentSchema, sameValue, settlementSchema, success, validContext } from "./rules.js";
import { adSpendCapEditSchema, cutMandateKeySchema } from "./state-schema.js";
import { adSpendCapView, capDecision } from "./ad-spend-cap.js";
type RepoDependencies = RepositoryDependencies & { store: StateStore };
/** Sum account exposure, excluding the replay’s own hold. Cumulative counters include nonoverlapping reservations. @complexity O(r), r <=10,000. */
function accountReserved(required: { state: SafetyState; accountId: string; amount: Money; window: { start: number; end: number }; cumulativePluginId?: string; existing?: ReservationRecord }): number {
 return Object.values(required.state.reservations).reduce((total, record) => {
  if (record === required.existing) return total;
  if (record.request.envelope.accountId !== required.accountId || !record.amount) return total;
  if (required.cumulativePluginId ? incomparableHold({ record, ...required }) : record.amount.currency !== required.amount.currency) {
   return required.cumulativePluginId ? Infinity : total;
  }
  if (!required.cumulativePluginId && (!record.window || record.window.start >= required.window.end || record.window.end <= required.window.start)) return total;
  const next = total + record.amount.minorUnits;
  return Number.isSafeInteger(next) ? next : Infinity;
 }, 0);
}
function incomparableHold({ record, amount, cumulativePluginId }: { record: ReservationRecord; amount: Money; cumulativePluginId?: string }): boolean {
 const pluginId = record.request.activation?.pluginId;
 return record.amount?.currency !== amount.currency || (pluginId !== undefined && pluginId !== cumulativePluginId);
}

/** Return the total commitment so the final provider read can check room before the first mutation. */
function accountCommitment(required: { state: SafetyState; request: EffectRequest; admission: DispatchAdmission; existing?: ReservationRecord }): number {
 const { moneyExposure: exposure, accountId, effects } = required.request.envelope;
 const { maximum, window, cumulativePluginId } = required.admission;
 if (!exposure) return effects.includes("ad_spend") ? Infinity : 0;
 if (!maximum || !window || !accountId || exposure.amount.currency !== maximum.currency) return Infinity;
 if (exposure.window.start < window.start || exposure.window.end > window.end) return Infinity;
 return accountReserved({ ...required, accountId, amount: exposure.amount, window, cumulativePluginId }) + exposure.amount.minorUnits;
}

function fitsAdmission({ commitment, admission }: { commitment: number; admission: DispatchAdmission }): boolean {
 return Number.isSafeInteger(commitment) && commitment <= (admission.maximum?.minorUnits ?? 0);
}
/** Idempotent exact reservation. Halt and duplicate operations are checked before writing any state. @complexity O(r), O(r) scan. */
function reserveInState(required: { state: SafetyState; request: FrozenDispatchRequest; admission: DispatchAdmission; dependencies: RepoDependencies }): Outcome<DispatchPermit> {
 const request = required.request;
 const accountId = request.envelope.accountId;
 if (accountId && required.state.halts[recordKey({ id: accountId })] && request.envelope.effects.some(effect => effect !== "read")) return failure({ message: "Account is halted" });
 const now = required.dependencies.clock.now({});
 if (required.admission.expiresAt <= now) return failure({ code: "expired", message: "Admission expired" });
 const key = recordKey({ id: request.envelope.operationId });
 const existing = required.state.reservations[key];
 const prior = existing ? existingPermit({ existing, request, now, admissionExpiresAt: required.admission.expiresAt }) : undefined;
 if (prior && !prior.ok) return prior;
 const commitment = accountCommitment({ ...required, existing });
 if (!fitsAdmission({ commitment, admission: required.admission })) return failure({ code: "limit_exceeded", message: "Reserved exposure exceeds verified authority" });
 const cap = assessSpendInState({ state: required.state, exposure: request.envelope.moneyExposure, timezone: required.dependencies.ownerTimezone, calendar: required.dependencies.calendar, now, existing });
 if (!cap.ok) return cap;
 const accounted = required.admission.cumulativePluginId ? { accountCommitmentMinor: commitment } : {};
 if (prior) return success({ value: { ...prior.value, ...accounted } });
 const permit: DispatchPermit = { operationId: request.envelope.operationId, argumentsDigest: request.envelope.argumentsDigest, approvalId: request.approvalId, expiresAt: required.admission.expiresAt, reservationId: required.dependencies.ids.next({}) };
 required.state.reservations[key] = { request: structuredClone(request), permit, amount: request.envelope.moneyExposure?.amount ?? null, window: request.envelope.moneyExposure?.window ?? null };
 return success({ value: { ...permit, ...accounted } });
}
/** Card preparation and atomic admission share the same cap decision. A retry counts its reservation once. */
function assessSpendInState(required: { state: SafetyState; exposure: FrozenDispatchRequest["envelope"]["moneyExposure"]; timezone: string; now: number; calendar?: SafetyCalendarPort; existing?: ReservationRecord }): Outcome<void> {
 const { state, exposure, timezone, now, existing } = required;
 const decision = capDecision({ cap: state.adSpendCap, candidate: exposure, timezone, now, calendar: required.calendar,
  reservations: state.adSpendCap && exposure ? Object.values(state.reservations).filter(record => record !== existing) : [] });
 return decision.allowed ? success({ value: undefined }) : failure({ code: "limit_exceeded", message: decision.message });
}
/** Replay preserves the reservation and caps handoff at the earlier deadline. @complexity O(n log n), bounded DTO. */
function existingPermit(required: { existing: ReservationRecord; request: FrozenDispatchRequest; now: number; admissionExpiresAt: number }): Outcome<DispatchPermit> {
 if (!sameValue({ left: required.existing.request, right: required.request })) return failure({ code: "conflict", message: "Operation key has different frozen arguments" });
 const permit = required.existing.permit;
 if (permit.expiresAt <= required.now) return failure({ code: "expired", message: "Reservation expired; reconcile outcome" });
 return success({ value: { ...permit, expiresAt: Math.min(permit.expiresAt, required.admissionExpiresAt) } });
}
/** Recheck allowance atomically at reservation, including settings and quote changes. @complexity O(g), O(g) scan. */
function reserveGenerationInState(required: { state: SafetyState; request: FrozenGenerationRequest; quote: Parameters<SafetyRepoPort["reserveGeneration"]>[0]["quote"]; expectedKind: "normal_write" | "exact_spend"; expectedRevision: number; dependencies: RepoDependencies }): Outcome<GenerationReservation> {
 if (required.quote.expiresAt <= required.dependencies.clock.now({})) return failure({ code: "expired", message: "Pricing evidence expired before dispatch" });
 const assessment = assessInState({ ...required, calendar: required.dependencies.calendar, now: required.dependencies.clock.now({}) });
 if (assessment.kind === "denied" || assessment.kind !== required.expectedKind || assessment.allowanceRevision !== required.expectedRevision) return failure({ code: "conflict", message: "Allowance authority changed before reservation" });
 const bound = enforceableBound(required);
 if (!bound) return failure({ message: "No enforceable USD upper bound" });
 const key = recordKey({ id: required.request.operationId });
 const existing = required.state.generations[key];
 if (existing) return generationRetry({ ...required, existing });
 const reservation: GenerationReservation = { reservationId: required.dependencies.ids.next({}), operationId: required.request.operationId, quoteId: required.quote.quoteId, dispatchDay: assessment.dispatchDay, allowanceRevision: assessment.allowanceRevision, amount: bound, kind: required.expectedKind };
 required.state.generations[key] = { request: structuredClone(required.request), quote: structuredClone(required.quote), reservation, latestObservation: null, actual: null };
 return success({ value: reservation });
}
/** Delegated generation needs a USD bound. An explicit spend approval may hold a provider-unit
 * bound (for example vendor credits); it never counts against the USD allowance. @complexity O(1). */
function enforceableBound(required: { state: SafetyState; quote: GenerationCostQuote; expectedKind: "normal_write" | "exact_spend" }): Money | null {
 const bound = required.quote.upperBound;
 return bound && (bound.currency === required.state.settings.amount.currency || required.expectedKind === "exact_spend") ? bound : null;
}
/** A settlement prevents duplicate provider execution; changed quotes require a new exact operation. @complexity O(n log n), bounded DTO. */
function generationRetry(required: { existing: SafetyState["generations"][string]; request: FrozenGenerationRequest; quote: Parameters<SafetyRepoPort["reserveGeneration"]>[0]["quote"] }): Outcome<GenerationReservation> {
 if (!sameGeneration(required)) return failure({ code: "conflict", message: "Generation operation has different quote or configuration" });
 if (required.existing.actual !== null) return failure({ code: "conflict", message: "Generation already settled" });
 return success({ value: required.existing.reservation });
}
/** Driver-independent repository. Mutations journal atomically; no external transport is constructed. @example createMemorySafetyRepo({ clock, ids, ownerTimezone: "America/Los_Angeles" }) @complexity O(r+g) per mutation, bounded state <=10,000 records. */
export function createSafetyRepository(required: RepoDependencies): SafetyRepoPort {
 return {
  async getGenerationAllowanceView(input, options) {
   if (!validContext(input)) return failure({ code: "invalid_input", message: "Invalid context" });
   if (options?.signal?.aborted) return failure({ code: "cancelled", message: "Allowance read cancelled" });
   return required.store.read({ context: input.context, change: ({ state }) => allowanceView({ state, calendar: required.calendar, now: required.clock.now({}) }) });
  },
  async snapshot(input) {
   if (!validContext(input)) return failure({ code: "invalid_input", message: "Invalid context" });
   return required.store.read({ context: input.context, change: ({ state }) => snapshotInState({ state, context: input.context, accountId: input.accountId }) });
  },
  async reserve(input) {
   if (!validContext(input) || !dispatchRequestSchema.safeParse(input.request).success || !input.admission) return failure({ code: "invalid_input", message: "Verified admission required" });
   const { context, request, admission } = structuredClone({ context: input.context, request: input.request, admission: input.admission });
   return required.store.transact({ context, change: ({ state }) => {
    const existing = state.reservations[recordKey({ id: request.envelope.operationId })];
    const outcome = reserveInState({ state, request, admission: admission!, dependencies: required });
    if (outcome.ok && !existing) appendJournal({ state, context, clock: required.clock, kind: "dispatch_reserved", operationId: request.envelope.operationId, value: outcome.value });
    return outcome;
   } });
  },
  async halt(input) {
   if (!validContext(input)) return failure({ code: "invalid_input", message: "Invalid context" });
   return required.store.transact({ context: input.context, change: ({ state }) => {
    const key = recordKey({ id: input.adAccountId });
    if (state.halts[key]) return success({ value: state.halts[key] });
    const receipt = { haltId: required.ids.next({}), adAccountId: input.adAccountId, epoch: state.revision + 1, remoteStatus: "pending" as const };
    state.halts[key] = receipt;
    appendJournal({ state, context: input.context, clock: required.clock, kind: "account_halted", operationId: receipt.haltId, value: receipt });
    return success({ value: receipt });
   } });
  },
  async resume(input, options) {
   if (!validContext({ context: input.context, ownerOnly: true })) return failure({ message: "Resume requires scoped owner" });
   if (options?.signal?.aborted) return failure({ code: "cancelled", message: "Resume cancelled" });
   return required.store.transact({ context: input.context, change: ({ state }) => {
    const key = recordKey({ id: input.adAccountId });
    const halt = state.halts[key];
    if (halt?.epoch !== input.haltEpoch) return failure({ code: "conflict", message: "The reviewed halt is no longer current" });
    delete state.halts[key];
    appendJournal({ state, context: input.context, clock: required.clock, kind: "account_resumed", operationId: halt.haltId, value: halt });
    return success({ value: { accountId: input.adAccountId, status: "resumed" } });
   } });
  },
  async getHalt(input) {
   if (!validContext(input)) return failure({ code: "invalid_input", message: "Invalid context" });
   return required.store.transact({ context: input.context, change: ({ state }) => {
    const halt = state.halts[recordKey({ id: input.accountId })];
    return halt ? success({ value: halt }) : failure({ message: "No local halt in scope" });
   } });
  },
  async setCutMandate(input, options) { return editCutMandate({ input, dependencies: required }, options); },
  async listCutMandates(input, options) {
   if (!validContext(input)) return failure({ code: "invalid_input", message: "Invalid context" });
   if (options?.signal?.aborted) return failure({ code: "cancelled", message: "Cut mandate read cancelled" });
   return required.store.read({ context: input.context, change: ({ state }) => success({ value: grantedMandates({ state }) }) });
  },
  async useCutMandate(input, options) { return admitMandatedCut({ input, dependencies: required }, options); },
  async getAdSpendCap(input, options) {
   if (!validContext(input)) return failure({ code: "invalid_input", message: "Invalid context" });
   if (options?.signal?.aborted) return failure({ code: "cancelled", message: "Ad-spend cap read cancelled" });
   return required.store.read({ context: input.context, change: ({ state }) => adSpendCapView({ cap: state.adSpendCap,
    reservations: Object.values(state.reservations), timezone: required.ownerTimezone, calendar: required.calendar, now: required.clock.now({}) }) });
  },
  async setAdSpendCap(input, options) { return editAdSpendCap({ input, dependencies: required }, options); },
  async assessAdSpend(input, options) {
   const exposure = moneyExposureSchema.safeParse(input.exposure);
   if (!validContext(input) || !exposure.success) return failure({ code: "invalid_input", message: "Invalid ad-spend exposure or context" });
   if (options?.signal?.aborted) return failure({ code: "cancelled", message: "Ad-spend cap assessment cancelled" });
   return required.store.read({ context: input.context, change: ({ state }) => {
    const { activation } = input;
    if (activation && !fitsAdmission({ commitment: accountCommitment({ state, ...activation }), admission: activation.admission }))
     return failure({ code: "limit_exceeded", message: "Reserved exposure exceeds verified authority" });
    return assessSpendInState({ state, exposure: exposure.data, timezone: required.ownerTimezone, calendar: required.calendar, now: required.clock.now({}) });
   } });
  },
  async getGenerationAllowance(input) {
   if (!validContext(input)) return failure({ code: "invalid_input", message: "Invalid context" });
   return required.store.transact({ context: input.context, change: ({ state }) => success({ value: state.settings }) });
  },
  async setGenerationAllowance(input) { return editAllowance({ input, dependencies: required }); },
  async assessGeneration(input) {
   if (!generationAssessmentSchema.safeParse(input).success || !validContext(input)) return failure({ code: "invalid_input", message: "Invalid generation request" });
   return required.store.transact({ context: input.context, change: ({ state }) => success({ value: assessInState({ ...input, state, calendar: required.calendar, now: required.clock.now({}) }) }) });
  },
  async reserveGeneration(input) {
   if (!validContext(input) || !generationAssessmentSchema.safeParse({ context: input.context, request: input.request, quote: input.quote }).success) return failure({ code: "invalid_input", message: "Invalid reservation" });
   return required.store.transact({ context: input.context, change: ({ state }) => {
    const existing = state.generations[recordKey({ id: input.request.operationId })];
    const outcome = reserveGenerationInState({ ...input, state, dependencies: required });
    if (outcome.ok && !existing) appendJournal({ state, context: input.context, clock: required.clock, kind: "generation_reserved", operationId: input.request.operationId, value: outcome.value });
    return outcome;
   } });
  },
  async getGenerationReservation(input) {
   if (!validContext(input)) return failure({ code: "invalid_input", message: "Invalid context" });
   return required.store.transact({ context: input.context, change: ({ state }) => {
    const record = Object.values(state.generations).find(value => value.reservation.reservationId === input.reservationId);
    return record ? success({ value: record.reservation }) : failure({ message: "No generation reservation in scope" });
   } });
  },
  async settleGeneration(input) {
   if (!validContext(input) || !settlementSchema.safeParse(input.settlement).success) return failure({ code: "invalid_input", message: "Invalid settlement" });
   return required.store.transact({ context: input.context, change: ({ state }) => {
    const observed = state.observations[recordKey({ id: input.settlement.observationId })];
    const outcome = settleInState({ state, settlement: input.settlement });
    if (outcome.ok && !observed) appendJournal({ state, context: input.context, clock: required.clock, kind: "generation_cost_observed", operationId: input.settlement.observationId, value: input.settlement });
    return outcome;
   } });
  },
 };
}
/** Grants and revocations are both durable and audited under the exact connection and account. */
async function editCutMandate(required: { input: Parameters<SafetyRepoPort["setCutMandate"]>[0]; dependencies: RepoDependencies }, optional?: Parameters<SafetyRepoPort["setCutMandate"]>[1]): Promise<Outcome<void>> {
 const { input, dependencies } = required;
 const { context, connectionId, accountId, granted } = input;
 if (!validContext({ context, ownerOnly: true })) return failure({ code: "forbidden", message: "Cut mandate setting requires scoped owner" });
 if (!cutMandateKeySchema.safeParse([connectionId, accountId]).success || typeof granted !== "boolean") return failure({ code: "invalid_input", message: "Invalid cut mandate setting" });
 if (optional?.signal?.aborted) return failure({ code: "cancelled", message: "Cut mandate setting cancelled" });
 return dependencies.store.transact({ context, change: ({ state }) => {
  const mandate = { granted, updatedAt: dependencies.clock.now({}) };
  state.cutMandates[recordKey({ id: [connectionId, accountId] })] = mandate;
  appendJournal({ state, context, clock: dependencies.clock, kind: granted ? "cut_mandate_granted" : "cut_mandate_revoked",
   operationId: dependencies.ids.next({}), value: { connectionId, accountId, ...mandate } });
  return success({ value: undefined });
 } });
}
function grantedMandates(required: { state: SafetyState }): CutMandate[] {
 return Object.entries(required.state.cutMandates).filter(([, mandate]) => mandate.granted).map(([key, mandate]) => {
  const [connectionId, accountId] = cutMandateKeySchema.parse(JSON.parse(key));
  return { connectionId, accountId, ...mandate };
 });
}
/** The authenticated caller establishes that the operation only reduces spend. This check binds current account authority. */
async function admitMandatedCut(required: { input: Parameters<SafetyRepoPort["useCutMandate"]>[0]; dependencies: RepoDependencies }, optional?: Parameters<SafetyRepoPort["useCutMandate"]>[1]): Promise<Outcome<void>> {
 const { input, dependencies } = required;
 const { context, connectionId, accountId, operationId } = input;
 if (!validContext({ context }) || !cutMandateKeySchema.safeParse([connectionId, accountId]).success || !idSchema.safeParse(operationId).success) return failure({ code: "forbidden", message: "No cut mandate for this account" });
 if (optional?.signal?.aborted) return failure({ code: "cancelled", message: "Cut mandate use cancelled" });
 return dependencies.store.transact({ context, change: ({ state }) => {
  const key = recordKey({ id: [connectionId, accountId] });
  if (!state.cutMandates[key]?.granted || state.halts[recordKey({ id: accountId })]) return failure({ code: "forbidden", message: "No cut mandate for this account" });
  appendJournal({ state, context, clock: dependencies.clock, kind: "mandate_cut", operationId, value: { connectionId, accountId } });
  return success({ value: undefined });
 } });
}
/** Owner-only compare-and-set; reservations survive edits and are compared to the current ceiling. */
async function editAdSpendCap(required: { input: Parameters<SafetyRepoPort["setAdSpendCap"]>[0]; dependencies: RepoDependencies }, optional?: Parameters<SafetyRepoPort["setAdSpendCap"]>[1]): Promise<Outcome<AdSpendCap | null>> {
 const { input, dependencies } = required;
 if (!validContext({ context: input.context, ownerOnly: true })) return failure({ code: "forbidden", message: "Ad-spend cap setting requires scoped owner" });
 const parsed = adSpendCapEditSchema.safeParse(input.settings);
 if (!parsed.success) return failure({ code: "invalid_input", message: "Ad-spend caps require positive amounts in one currency, with daily at most weekly (when set) at most monthly" });
 if (optional?.signal?.aborted) return failure({ code: "cancelled", message: "Ad-spend cap setting cancelled" });
 const edit = parsed.data;
 const { expectedRevision } = edit;
 return dependencies.store.transact({ context: input.context, change: ({ state }) => {
  const before = state.adSpendCap;
  if (expectedRevision !== (before?.revision ?? 0)) return failure({ code: "conflict", message: "Stale ad-spend cap revision" });
  const revision = expectedRevision + 1;
  const after = "remove" in edit ? null
   : { daily: edit.daily, ...(edit.weekly ? { weekly: edit.weekly } : {}), monthly: edit.monthly, revision };
  state.adSpendCap = after;
  appendJournal({ state, context: input.context, clock: dependencies.clock, kind: "ad_spend_cap_changed", operationId: `ad-spend-cap:${revision}`, value: { before, after } });
  return success({ value: after });
 } });
}
/** Reuse dispatch accounting on a private read snapshot. Pending bounds survive expiry/midnight;
 * incomparable totals or disputed charges fail closed rather than display a fictional balance.
 * @complexity O(g) scan, g <=10,000; local rollover is O(log 48h), no writes.
 */
function allowanceView(required: { state: SafetyState; now: number; calendar?: SafetyCalendarPort }): Outcome<{ daily: Money; remaining: Money; timezone: string }> {
 const cycle = activeCycle(required);
 const usage = generationUsage({ state: required.state, day: cycle.day });
 if (required.state.discrepancy || !Number.isSafeInteger(usage)) return failure({ code: "unavailable", message: "Allowance requires cost reconciliation" });
 return success({ value: { daily: required.state.settings.amount,
  remaining: { currency: required.state.settings.amount.currency, minorUnits: Math.max(0, required.state.settings.amount.minorUnits - usage) }, timezone: cycle.timezone } });
}
/** Owner-only compare-and-swap edits keep all incurred accounting. @complexity O(log 48h), O(1). */
async function editAllowance(required: { input: Parameters<SafetyRepoPort["setGenerationAllowance"]>[0]; dependencies: RepoDependencies }): Promise<Outcome<Parameters<SafetyRepoPort["setGenerationAllowance"]>[0]["settings"]>> {
 const input = required.input;
 if (!allowanceEditSchema.safeParse(input).success || !validContext({ context: input.context, ownerOnly: true })) return failure({ code: "forbidden", message: "Allowance setting requires scoped owner" });
 if (input.settings.amount.currency !== "USD" || !validTimezone({ timezone: input.settings.dayTimezone, calendar: required.dependencies.calendar })) return failure({ code: "invalid_input", message: "USD and a valid owner timezone are required" });
 return required.dependencies.store.transact({ context: input.context, change: ({ state }) => {
  if (input.settings.revision !== state.settings.revision) return failure({ code: "conflict", message: "Stale allowance setting revision" });
  activeCycle({ state, calendar: required.dependencies.calendar, now: required.dependencies.clock.now({}) });
  const before = structuredClone(state.settings);
  state.settings = { ...structuredClone(input.settings), revision: state.settings.revision + 1 };
  appendJournal({ state, context: input.context, clock: required.dependencies.clock, kind: "allowance_setting_changed", operationId: `allowance:${state.settings.revision}`, value: { before, after: state.settings } });
  return success({ value: state.settings });
 } });
}
/** Snapshot distinguishes unresolved commitments from charges; approval is never a charge. @complexity O(r+g), O(r+g) space. */
function snapshotInState(required: { state: SafetyState; context: CallContext; accountId: string }): Outcome<SafetySnapshot> {
 const records = Object.values(required.state.reservations).filter(record => record.request.envelope.accountId === required.accountId);
 const reserved = records.reduce((sum, record) => sum + (record.amount?.minorUnits ?? 0), 0);
 const currencies = new Set(records.map(record => record.amount?.currency).filter(Boolean));
 if (currencies.size > 1 || !Number.isSafeInteger(reserved)) return failure({ message: "Snapshot currency or total is incomparable" });
 const currency = records.find(record => record.amount)?.amount?.currency ?? "USD";
 const halt = required.state.halts[recordKey({ id: required.accountId })];
 const entry = halt && required.state.journal[halt.epoch - 1];
 const at = entry?.kind === "account_halted" && entry.operationId === halt?.haltId ? entry.at : null;
 return success({ value: { scope: required.context.scope, revision: required.state.revision, halted: Boolean(halt),
  ...(halt ? { halt: { epoch: halt.epoch, at } } : {}), reserved: { minorUnits: reserved, currency }, settled: { minorUnits: 0, currency } } });
}
