import { failedWithCause } from "@open-marketing/contracts";
/** Paid sending accounting is independent of generation and grants no dispatch authority. */
import { z } from "zod";
import { paidSendingAllowanceSchema, type PaidSendingAllowance, callContextSchema, moneySchema, epochSchema, idSchema, digestSchema, generationCostQuoteSchema, parseBoundary } from "@open-marketing/contracts";
import type { CallContext, CallOptions, ClockPort, ObserverPort, Outcome } from "@open-marketing/contracts";
import type { SafetySqlDatabase, SafetySqlSession } from "./sql.js";
import { failure, success, sameValue, settlementSchema } from "./rules.js";
import { localDay, nextRollover, validTimezone } from "./state.js";

/** Versioned USD daily setting; revision is a compare-and-swap token, not a grant. */
export { paidSendingAllowanceSchema };
export type { PaidSendingAllowance };
const quoteSchema = generationCostQuoteSchema.pick({ quoteId: true, argumentsDigest: true, estimated: true, upperBound: true, pricingEvidenceId: true, expiresAt: true, status: true });
const reservationSchema = z.strictObject({ reservationId: idSchema, operationId: idSchema, dispatchDay: z.string().max(120), amount: moneySchema });
const reserveSchema = z.strictObject({ context: callContextSchema, operationId: idSchema, argumentsDigest: digestSchema, quote: quoteSchema });
const settleSchema = z.strictObject({ context: callContextSchema, settlement: settlementSchema });
const stateSchema = paidSendingAllowanceSchema.extend({ cycle: z.strictObject({ day: z.string().max(120), end: epochSchema }).nullable().default(null),
    reservations: z.array(z.strictObject({ quote: quoteSchema, reservation: reservationSchema, actual: z.null(), latestObservation: z.null() })).max(1000).default([]) });
const chargeSchema = z.object({ day: z.string(), actual: epochSchema, observationId: idSchema });
type Charge = z.infer<typeof chargeSchema>;
type Settlement = z.infer<typeof settlementSchema>;
type DayUsage = { count: number; spent: number };
type Ledger = { usage: DayUsage; observations?: number; now?: number; charge?: Charge; observation?: Settlement; next?: Charge };
type State = z.infer<typeof stateSchema>;
type Change<T> = (required: { current: State; ledger: Ledger }) => Outcome<T>;
type Access<T> = { context: CallContext; operation: string; operationId: string; write: boolean; evidence: unknown; change: Change<T>; readClock?: () => number; settlement?: Settlement };
type Store = { access<T>(required: Access<T>): Promise<Outcome<T>> };
/** Outcomes that replay already-committed evidence; stores return them without a revision or journal write. */
const replays = new WeakSet<object>();
function replayed<T>(required: { outcome: Outcome<T> }): Outcome<T> {
    replays.add(required.outcome);
    return required.outcome;
}
/** Accounting only; callers must still obtain current policy/grant authority before sending.
 * Settlements append evidence; corrections must name their current predecessor.
 * @example await allowances.reserve({ context, operationId, argumentsDigest, quote }); */
export interface PaidSendingAllowances {
    get(required: { context: CallContext }, optional?: CallOptions): Promise<Outcome<PaidSendingAllowance>>;
    set(required: { context: CallContext; settings: PaidSendingAllowance }, optional?: CallOptions): Promise<Outcome<PaidSendingAllowance>>;
    reserve(required: z.infer<typeof reserveSchema>, optional?: CallOptions): Promise<Outcome<z.infer<typeof reservationSchema>>>;
    settle(required: z.infer<typeof settleSchema>, optional?: CallOptions): Promise<Outcome<void>>;
}
function settings(required: { current: State }): PaidSendingAllowance {
    const { dailyLimit, timezone, revision } = required.current;
    return { dailyLimit, timezone, revision };
}
/** Legacy settings acquire empty accounting, never a reset financial limit. */
function defaults(required: { timezone: string }): State {
    if (!validTimezone(required)) throw new Error("Paid sending timezone required");
    return stateSchema.parse({ dailyLimit: { currency: "USD", minorUnits: 500 }, timezone: required.timezone, revision: 0 });
}
function key(required: { context: CallContext }): string {
    return JSON.stringify(["paid-sending", required.context.scope.ownerId, required.context.scope.workspaceId]);
}
/** All four methods use the same serialized store and typed/observed boundary. */
function service(required: { store: Store; observer: ObserverPort; clock: ClockPort }, optional?: { accountingServiceId?: string }): PaidSendingAllowances {
    /** Authenticated scope owners manage settings; the configured server service only accounts. */
    function admitted(input: { context: CallContext; operation: string }): boolean {
        const { principal, scope } = input.context;
        if (principal.kind === "owner") return principal.ownerId === scope.ownerId;
        return (input.operation === "reserve" || input.operation === "settle") && principal.kind === "service" && principal.serviceId === optional?.accountingServiceId;
    }
    async function access<T>(input: Access<T>): Promise<Outcome<T>> {
        let result: Outcome<T>;
        try { result = await required.store.access(input); }
        catch (error) { result = failedWithCause({ outcome: failure({ code: "unavailable", message: "Paid sending accounting unavailable" }), error }); }
        try { required.observer.observe({ operation: "safety.paidSending." + input.operation, outcome: result.ok ? "ok" : result.error.code,
            correlationId: input.context.correlationId, traceId: input.context.traceId, runId: input.context.runId, ...(!result.ok && result.error.cause ? { vendorMessage: result.error.cause } : {}) }); } catch { /* Diagnostics cannot change committed accounting. */ }
        return structuredClone(result);
    }
    async function run<I extends { context: CallContext }, T>(input: { schema: z.ZodType<I>; value: I; operation: string; operationId: string; write: boolean; change(value: I): Change<T>; settlement?(value: I): Settlement }, optional?: CallOptions): Promise<Outcome<T>> {
        const parsed = parseBoundary({ schema: input.schema, input: input.value });
        if (!parsed.ok) return parsed;
        if (optional?.signal?.aborted) return failure({ code: "cancelled", message: "Paid sending cancelled" });
        const context = parsed.value.context;
        if (!admitted({ context, operation: input.operation })) return failure({ code: "forbidden", message: "Paid sending accounting caller forbidden" });
        return access({ context, operation: input.operation, operationId: input.operationId, write: input.write, evidence: parsed.value, change: input.change(parsed.value),
            readClock: input.operation === "reserve" ? () => required.clock.now({}) : undefined, settlement: input.settlement?.(parsed.value) });
    }
    return {
        get: (input, options) => run({ schema: z.strictObject({ context: callContextSchema }), value: input, operation: "get", operationId: "settings", write: false, change: () => current => success({ value: settings(current) }) }, options),
        set: (input, options) => run({ schema: z.strictObject({ context: callContextSchema, settings: paidSendingAllowanceSchema }), value: input, operation: "set", operationId: "settings", write: true, change: value => current => update({ ...current, settings: value.settings }) }, options),
        reserve: (input, options) => run({ schema: reserveSchema, value: input, operation: "reserve", operationId: input.operationId, write: true, change: value => current => reserve({ ...current, input: value }) }, options),
        settle: (input, options) => run({ schema: settleSchema, value: input, operation: "settle", operationId: input.settlement?.reservationId, write: true, settlement: value => value.settlement, change: value => current => settle({ ...current, settlement: value.settlement }) }, options),
    };
}
/** CAS protects settings; timezone edits take effect only at the active zone's next midnight. */
function update(required: { current: State; settings: PaidSendingAllowance }): Outcome<PaidSendingAllowance> {
    if (!validTimezone({ timezone: required.settings.timezone }) || required.settings.dailyLimit.currency !== "USD") return failure({ code: "invalid_input", message: "Paid sending requires USD and a valid timezone" });
    if (required.settings.revision !== required.current.revision) return failure({ code: "conflict", message: "Stale paid sending revision" });
    const parsed = parseBoundary({ schema: paidSendingAllowanceSchema, input: { ...required.settings, revision: required.current.revision + 1 } });
    if (!parsed.ok) return parsed;
    Object.assign(required.current, required.settings);
    return parsed;
}
/** Known, current USD bounds must cover the estimate and bind the exact arguments. */
function exactQuote(required: { quote: z.infer<typeof quoteSchema>; argumentsDigest: string; now: number }): boolean {
    const { quote, argumentsDigest, now } = required;
    if (quote.status !== "known" || quote.expiresAt <= now || quote.argumentsDigest !== argumentsDigest) return false;
    return quote.upperBound !== null && quote.estimated !== null && quote.upperBound.currency === "USD" && quote.estimated.currency === "USD" && quote.upperBound.minorUnits >= quote.estimated.minorUnits;
}
/** Reserve conservatively: unresolved bounds count every day, settled charges on dispatch day.
 * Only unsettled operations replay their frozen quote/day; settled keys conflict.
 * @complexity O(r), r <=1,000. */
function reserve(required: { current: State; input: z.infer<typeof reserveSchema>; ledger: Ledger }): Outcome<z.infer<typeof reservationSchema>> {
    const { current, input, ledger } = required;
    const now = ledger.now!;
    const quote = input.quote;
    if (!quote.upperBound || !exactQuote({ quote, argumentsDigest: input.argumentsDigest, now })) return failure({ code: "forbidden", message: "exact_spend_required" });
    const prior = current.reservations.find(record => record.reservation.operationId === input.operationId);
    if (ledger.charge) return failure({ code: "conflict", message: "Paid sending operation already settled" });
    if (prior) return sameValue({ left: prior.quote, right: quote }) ? replayed({ outcome: success({ value: prior.reservation }) }) : failure({ code: "conflict", message: "Paid sending operation changed" });
    if (current.reservations.length + ledger.usage.count >= 1000) return failure({ code: "limit_exceeded", message: "Paid sending reservation capacity reached" });
    const day = current.cycle!.day;
    const used = current.reservations.reduce((total, record) => total + record.reservation.amount.minorUnits, ledger.usage.spent);
    if (quote.upperBound.minorUnits > current.dailyLimit.minorUnits - used) return failure({ code: "forbidden", message: "exact_spend_required" });
    const reservation = { reservationId: input.operationId, operationId: input.operationId, dispatchDay: day, amount: quote.upperBound };
    current.reservations.push({ quote, reservation, actual: null, latestObservation: null });
    return success({ value: reservation });
}
/** Evidence deduplicates and corrections link; no existing journal row is overwritten. */
function settle(required: { current: State; ledger: Ledger; settlement: Settlement }): Outcome<void> {
    const { current, ledger, settlement } = required;
    const prior = ledger.observation;
    if (prior) return sameValue({ left: prior, right: settlement }) ? replayed({ outcome: success({ value: undefined }) }) : failure({ code: "conflict", message: "Paid sending observation changed" });
    const index = current.reservations.findIndex(item => item.reservation.reservationId === settlement.reservationId);
    const day = ledger.charge?.day ?? current.reservations[index]?.reservation.dispatchDay;
    if (!day || settlement.actual.currency !== "USD") return failure({ code: "invalid_input", message: "Paid sending reservation/currency mismatch" });
    if ((settlement.correctsObservationId ?? null) !== (ledger.charge?.observationId ?? null)) return failure({ code: "conflict", message: "Correction must name current observation" });
    if ((ledger.observations ?? 0) >= 1000) return failure({ code: "limit_exceeded", message: "Paid sending observation capacity reached" });
    if (index !== -1) current.reservations.splice(index, 1);
    ledger.next = { day, observationId: settlement.observationId, actual: settlement.actual.minorUnits };
    return success({ value: undefined });
}

/** A timezone edit takes effect at the frozen cycle's next midnight. */
function advanceCycle({ current, now }: { current: State; now?: number }): string | undefined {
    if (now === undefined) return;
    if (!current.cycle || now >= current.cycle.end) current.cycle = { day: localDay({ now, timezone: current.timezone }), end: nextRollover({ now, timezone: current.timezone }) };
    return current.cycle.day;
}

async function loadLedger(required: { session: SafetySqlSession; scopeKey: string; operationId: string; settlement?: Settlement; now?: number; day?: string }): Promise<Ledger> {
    const { session, scopeKey, operationId, settlement, now, day } = required;
    const ledger: Ledger = { now, usage: { count: 0, spent: 0 } };
    if (day === undefined && !settlement) return ledger;
    const charge = await session.query({ text: 'SELECT dispatch_day AS day, actual, observation_id AS "observationId" FROM safety_paid_sending_settled WHERE scope_key=$1 AND reservation_id=$2', values: [scopeKey, operationId] });
    ledger.charge = charge.rows.length ? chargeSchema.parse(charge.rows[0]) : undefined;
    if (day !== undefined) {
        const usage = await session.query({ text: "SELECT COUNT(*) AS count, COALESCE(SUM(actual), 0) AS spent FROM safety_paid_sending_settled WHERE scope_key=$1 AND dispatch_day=$2", values: [scopeKey, day] });
        ledger.usage = z.object({ count: epochSchema, spent: z.number().nonnegative() }).parse(usage.rows[0]);
    }
    if (settlement) await loadObservation({ session, scopeKey, settlement, ledger });
    return ledger;
}

/** Receipt identity is global within the scope. The bound is per reservation's correction chain. */
async function loadObservation({ session, scopeKey, settlement, ledger }: {
    session: SafetySqlSession; scopeKey: string; settlement: Settlement; ledger: Ledger;
}): Promise<void> {
    const observation = await session.query({ text: `SELECT json_extract(payload,'$.evidence.settlement') AS evidence FROM safety_journal
        WHERE scope_key=$1 AND kind='paid_sending_settle' AND json_extract(payload,'$.evidence.settlement.observationId')=$2`, values: [scopeKey, settlement.observationId] });
    if (observation.rows.length) ledger.observation = settlementSchema.parse(JSON.parse(z.string().max(8192).parse(observation.rows[0].evidence)));
    const query = await session.query({ text: "SELECT COUNT(*) AS count FROM safety_journal WHERE scope_key=$1 AND operation_id=$2 AND kind='paid_sending_settle'",
        values: [scopeKey, settlement.reservationId] });
    ledger.observations = epochSchema.parse(query.rows[0]?.count);
}

async function saveCharge({ session, scopeKey, operationId, charge }: { session: SafetySqlSession; scopeKey: string; operationId: string; charge: Charge }): Promise<void> {
    await session.query({ text: `INSERT INTO safety_paid_sending_settled (scope_key, reservation_id, dispatch_day, actual, observation_id)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT (scope_key, reservation_id) DO UPDATE SET actual=excluded.actual, observation_id=excluded.observation_id`,
        values: [scopeKey, operationId, charge.day, charge.actual, charge.observationId] });
}

/** Atomic pending state, settled charges and append-only evidence. Settled keys and receipts grow for permanent idempotency and audit.
 * Revision tracks every accounting write. Corrupt/oversized storage fails closed.
 * Optional accountingServiceId admits that authenticated service for reserve/settle only.
 * @example createSqlPaidSendingAllowances({ db, clock, observer, timezone: "America/Los_Angeles" }, { accountingServiceId: "sending-worker" })
 * @complexity Bounded pending serialization and indexed reads for a single operation and dispatch day. */
export function createSqlPaidSendingAllowances(required: { db: SafetySqlDatabase; clock: ClockPort; observer: ObserverPort; timezone: string }, optional?: { accountingServiceId?: string }): PaidSendingAllowances {
    const initial = defaults(required);
    return service({ ...required, store: { access: input => required.db.transaction({ work: async ({ session }) => {
        const scopeKey = key(input);
        const rows = await session.query({ text: "SELECT payload FROM safety_state WHERE scope_key=$1", values: [scopeKey] });
        const row = z.array(z.object({ payload: z.string().max(4_194_304) })).max(1).parse(rows.rows)[0];
        const current = stateSchema.parse(row ? JSON.parse(row.payload) : initial);
        const revision = current.revision;
        const before = settings({ current });
        // Read the clock only once this transaction holds the state: a queued reserve must use its commit-time day and quote expiry.
        const now = input.readClock?.();
        const day = advanceCycle({ current, now });
        const ledger = await loadLedger({ ...input, session, scopeKey, now, day });
        const result = input.change({ current, ledger });
        if (!result.ok || !input.write || replays.has(result)) return result;
        current.revision++;
        const payload = JSON.stringify(current);
        if (payload.length > 4_194_304) return failure({ code: "limit_exceeded", message: "Paid sending storage bound exceeded" });
        await session.query({ text: "INSERT INTO safety_state (scope_key, version, payload) VALUES ($1,0,$2) ON CONFLICT (scope_key) DO NOTHING", values: [scopeKey, JSON.stringify(initial)] });
        const saved = await session.query({ text: "UPDATE safety_state SET version=$1, payload=$2 WHERE scope_key=$3 AND version=$4 RETURNING version", values: [current.revision, payload, scopeKey, revision] });
        if (saved.rows.length !== 1) throw new Error("Paid sending CAS lost");
        if (ledger.next) await saveCharge({ session, scopeKey, operationId: input.operationId, charge: ledger.next });
        const kind = input.operation === "set" ? "paid_sending_setting_changed" : "paid_sending_" + input.operation;
        await session.query({ text: "INSERT INTO safety_journal (scope_key, sequence, kind, operation_id, payload) VALUES ($1,$2,$3,$4,$5)", values: [scopeKey, current.revision, kind, input.operationId,
            JSON.stringify({ before, after: settings({ current }), evidence: input.evidence, recordedAt: required.clock.now({}), context: input.context })] });
        return result;
    } }) } }, optional);
}
type MemoryScope = { current: State; charges: Map<string, Charge>; observations: Map<string, Settlement>; counts: Map<string, number>; days: Map<string, Map<string, Charge>> };

/** Synchronous scoped mutation is the SQL adapter double; failed changes never leak state.
 * Optional accountingServiceId admits that authenticated service for reserve/settle only.
 * @example createMemoryPaidSendingAllowances({ timezone: "UTC", clock, observer }, { accountingServiceId: "sending-worker" })
 * @complexity Bounded pending copies and a scan of the active day's charges.
 */
export function createMemoryPaidSendingAllowances(required: { timezone: string; observer: ObserverPort; clock: ClockPort }, optional?: { accountingServiceId?: string }): PaidSendingAllowances {
    const initial = defaults(required);
    const states = new Map<string, MemoryScope>();
    return service({ ...required, store: { async access(input) {
        const scopeKey = key(input);
        const scope: MemoryScope = states.get(scopeKey) ?? { current: initial, charges: new Map(), observations: new Map(), counts: new Map(), days: new Map() };
        const current = structuredClone(scope.current);
        const now = input.readClock?.();
        const day = advanceCycle({ current, now });
        const charges = scope.days.get(day ?? "");
        const ledger: Ledger = { now, usage: { count: charges?.size ?? 0, spent: 0 },
            charge: scope.charges.get(input.operationId), observations: scope.counts.get(input.operationId), observation: input.settlement && scope.observations.get(input.settlement.observationId) };
        for (const charge of charges?.values() ?? []) ledger.usage.spent += charge.actual;
        const result = input.change({ current, ledger });
        if (result.ok && input.write && !replays.has(result)) {
            current.revision++;
            scope.current = current;
            if (ledger.next && input.settlement) saveMemoryCharge({ scope, charge: ledger.next, settlement: input.settlement });
            states.set(scopeKey, scope);
        }
        return result;
    } } }, optional);
}
function saveMemoryCharge({ scope, charge, settlement }: { scope: MemoryScope; charge: Charge; settlement: Settlement }): void {
    const day = scope.days.get(charge.day) ?? new Map<string, Charge>();
    day.set(settlement.reservationId, charge);
    scope.days.set(charge.day, day);
    scope.charges.set(settlement.reservationId, charge);
    scope.observations.set(settlement.observationId, settlement);
    scope.counts.set(settlement.reservationId, (scope.counts.get(settlement.reservationId) ?? 0) + 1);
}
