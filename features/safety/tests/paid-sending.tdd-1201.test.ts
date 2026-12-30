import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ObserverPort } from "@open-marketing/contracts";
import {
 createMemoryPaidSendingAllowances, createSqlPaidSendingAllowances, paidSendingAllowanceSchema,
} from "../index.js";
import type { PaidSendingAllowances } from "../index.js";
import { context, NOW, sqliteFixture, timing, unwrap } from "./fixtures.js";

const observer = { observe() {} };
const spendRequired = { ok: false, error: { code: "forbidden", message: "exact_spend_required", retryable: false } };
const usd = (required: { cents: number }) => ({ currency: "USD", minorUnits: required.cents });

function send(required: { operationId: string; cents: number; estimate?: number }) {
 const argumentsDigest = "a".repeat(64);
 return {
  context, operationId: required.operationId, argumentsDigest,
  quote: {
   quoteId: "quote:" + required.operationId, argumentsDigest,
   estimated: usd({ cents: required.estimate ?? required.cents }), upperBound: usd(required),
   pricingEvidenceId: "send-pricing", expiresAt: NOW + 60_000, status: "known" as const,
  },
 };
}

function reserved(required: { operationId: string; cents: number }) {
 return {
  reservationId: required.operationId, operationId: required.operationId,
  dispatchDay: "UTC:2026-10-01", amount: usd(required),
 };
}

for (const backend of ["memory", "sql"] as const) describe("paid-sending port / " + backend, () => {
 let sqlite: ReturnType<typeof sqliteFixture> | undefined;
 let time: ReturnType<typeof timing>;
 let allowances: PaidSendingAllowances;
 beforeEach(() => {
  time = timing();
  const dependencies = { clock: time.clock, observer, timezone: "UTC" };
  sqlite = backend === "sql" ? sqliteFixture() : undefined;
  allowances = sqlite
   ? createSqlPaidSendingAllowances({ ...dependencies, db: sqlite.port })
   : createMemoryPaidSendingAllowances(dependencies);
 });
 afterEach(() => sqlite?.close());

 it("admits seeded outstanding ceilings totaling exactly five dollars and denies the next cent", async () => {
  expect(await allowances.get({ context })).toEqual({
   ok: true, value: { dailyLimit: usd({ cents: 500 }), timezone: "UTC", revision: 0 },
  });
  let seed = 1201;
  let remainder = 500;
  for (let index = 0; index < 10; index++) {
   seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
   const cents = 1 + seed % 39;
   const part = { operationId: "part-" + index, cents };
   expect(await allowances.reserve(send(part))).toEqual({ ok: true, value: reserved(part) });
   remainder -= cents;
  }
  const last = { operationId: "exact-limit", cents: remainder };
  expect(await allowances.reserve(send(last))).toEqual({ ok: true, value: reserved(last) });
  expect(await allowances.reserve(send({ operationId: "extra-cent", cents: 1 }))).toEqual(spendRequired);
  expect(await allowances.reserve(send(last))).toEqual({ ok: true, value: reserved(last) });
 });

 it("holds the quoted per-send ceiling when the estimate is smaller", async () => {
  const first = { operationId: "bounded-send", cents: 480, estimate: 2 };
  expect(await allowances.reserve(send(first))).toEqual({ ok: true, value: reserved(first) });
  expect(await allowances.reserve(send({ operationId: "exceeds-remaining", cents: 21 }))).toEqual(spendRequired);
  const remainder = { operationId: "exact-remaining", cents: 20 };
  expect(await allowances.reserve(send(remainder))).toEqual({ ok: true, value: reserved(remainder) });
 });

 const quoteCases = [
  { scenario: "missing estimate", change: { estimated: null } },
  { scenario: "non-USD estimate", change: { estimated: { currency: "EUR", minorUnits: 500 } } },
  { scenario: "unknown status with numeric bounds", change: { status: "unknown" as const } },
 ];
 it.each(quoteCases)("denies a quote with $scenario and reserves after correction", async ({ change }) => {
  const operation = { operationId: "contained-send", cents: 500 };
  const input = send(operation);
  expect(await allowances.reserve({ ...input, quote: { ...input.quote, ...change } })).toEqual(spendRequired);
  expect(await allowances.reserve(input)).toEqual({ ok: true, value: reserved(operation) });
 });

 it("cancels an already-aborted reserve before consuming any allowance", async () => {
  const operation = { operationId: "cancelled-send", cents: 500 };
  const input = send(operation);
  const before = await allowances.get({ context });
  expect(await allowances.reserve(input, { signal: AbortSignal.abort() })).toEqual({
   ok: false, error: { code: "cancelled", message: "Paid sending cancelled", retryable: false },
  });
  expect(await allowances.get({ context })).toEqual(before);
  expect(await allowances.reserve(input)).toEqual({ ok: true, value: reserved(operation) });
 });

 it("rejects a quote at the expiry instant and accepts a refreshed quote for the same operation", async () => {
  const operation = { operationId: "refresh-quote", cents: 500 };
  const input = send(operation);
  time.setNow({ now: input.quote.expiresAt });
  expect(await allowances.reserve(input)).toEqual(spendRequired);
  expect(await allowances.reserve({ ...input, quote: { ...input.quote, expiresAt: input.quote.expiresAt + 1 } })).toEqual({
   ok: true, value: reserved(operation),
  });
 });

 it("keeps the original exposure when a settlement uses another currency", async () => {
  const full = { operationId: "full-send", cents: 500 };
  unwrap({ outcome: await allowances.reserve(send(full)) });
  const settlement = { reservationId: full.operationId, observationId: "receipt", actual: { currency: "EUR", minorUnits: 0 } };
  expect(await allowances.settle({ context, settlement })).toEqual({
   ok: false, error: { code: "invalid_input", message: "Paid sending reservation/currency mismatch", retryable: false },
  });
  const next = { operationId: "next-send", cents: 500 };
  expect(await allowances.reserve(send(next))).toEqual(spendRequired);
  unwrap({ outcome: await allowances.settle({ context, settlement: { ...settlement, actual: usd({ cents: 0 }) } }) });
  expect(await allowances.reserve(send(next))).toEqual({ ok: true, value: reserved(next) });
 });

 it("rejects a fractional cost before it can consume allowance", async () => {
  const operation = { operationId: "fractional-send", cents: 500 };
  const input = send({ ...operation, estimate: 499 });
  expect(await allowances.reserve({ ...input, quote: { ...input.quote, upperBound: usd({ cents: 499.5 }) } })).toEqual({
   ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false },
  });
  expect(await allowances.reserve(input)).toEqual({ ok: true, value: reserved(operation) });
 });
});

it("round-trips safe integer settings and refuses seeded fractional or negative costs", () => {
 const cents = [0, 500, Number.MAX_SAFE_INTEGER];
 let seed = 1201;
 for (let index = 0; index < 20; index++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  cents.push(seed);
 }
 for (const valid of cents) {
  const settings = { dailyLimit: usd({ cents: valid }), timezone: "UTC", revision: 1 };
  expect(paidSendingAllowanceSchema.safeParse(settings)).toEqual({ success: true, data: settings });
  expect(paidSendingAllowanceSchema.safeParse({ ...settings, dailyLimit: usd({ cents: -valid - 1 }) }).success).toBe(false);
 }
 expect(paidSendingAllowanceSchema.safeParse({ dailyLimit: usd({ cents: 0.5 }), timezone: "UTC", revision: 1 }).success).toBe(false);
});

it("upgrades existing pending and settled reservations without losing charges or receipt identity", async () => {
 const sqlite = sqliteFixture({ legacyPaidSending: true });
 const scope = JSON.stringify(["paid-sending", context.scope.ownerId, context.scope.workspaceId]);
 const pending = { operationId: "legacy-pending", cents: 200 };
 const settled = { operationId: "legacy-settled", cents: 300 };
 const settlement = { reservationId: settled.operationId, observationId: "legacy-evidence", actual: usd({ cents: 300 }) };
 const payload = { dailyLimit: usd({ cents: 500 }), timezone: "UTC", revision: 3,
  reservations: [
   { quote: send(pending).quote, reservation: reserved(pending), actual: null, latestObservation: null },
   { quote: send(settled).quote, reservation: reserved(settled), actual: settlement.actual, latestObservation: settlement.observationId },
  ], observations: [settlement] };
 try {
  sqlite.db.prepare("INSERT INTO safety_state (scope_key, version, payload) VALUES (?, 3, ?)").run(scope, JSON.stringify(payload));
  const evidence = JSON.stringify({ evidence: { context, settlement } });
  sqlite.db.prepare("INSERT INTO safety_journal VALUES (?, 3, 'paid_sending_settle', ?, ?)").run(scope, settled.operationId, evidence);
  sqlite.db.exec(readFileSync(new URL("../migrations/0003_paid_sending_settled.sql", import.meta.url), "utf8"));
  const allowances = createSqlPaidSendingAllowances({ db: sqlite.port, clock: timing().clock, observer, timezone: "UTC" });
  expect(await allowances.reserve(send(pending))).toEqual({ ok: true, value: reserved(pending) });
  expect(await allowances.reserve(send(settled))).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(await allowances.settle({ context, settlement })).toEqual({ ok: true, value: undefined });
  expect(await allowances.reserve(send({ operationId: "over", cents: 1 }))).toEqual(spendRequired);
  expect(sqlite.db.prepare("SELECT payload FROM safety_journal").all()).toEqual([{ payload: evidence }]);
 } finally { sqlite.close(); }
});

describe("durable paid-sending accounting", () => {
 let sqlite: ReturnType<typeof sqliteFixture>;
 let time: ReturnType<typeof timing>;
 beforeEach(() => { sqlite = sqliteFixture(); time = timing(); });
 afterEach(() => sqlite.close());

 function open(required: { observer?: ObserverPort } = {}) {
  return createSqlPaidSendingAllowances({ db: sqlite.port, clock: time.clock, timezone: "UTC", observer: required.observer ?? observer });
 }

 function financialEvidence() {
  const rows = sqlite.db.prepare("SELECT sequence, kind, operation_id, payload FROM safety_journal ORDER BY sequence").all() as {
   sequence: number; kind: string; operation_id: string; payload: string;
  }[];
  return rows.map(({ payload, ...row }) => ({ ...row, value: JSON.parse(payload) }));
 }

 it("retains the persisted limit and revision when reopening legacy settings-only state", async () => {
  const scopeKey = JSON.stringify(["paid-sending", context.scope.ownerId, context.scope.workspaceId]);
  const legacy = { dailyLimit: usd({ cents: 325 }), timezone: "UTC", revision: 7 };
  sqlite.db.prepare("INSERT INTO safety_state (scope_key, version, payload) VALUES (?, ?, ?)").run(scopeKey, 7, JSON.stringify(legacy));
  const allowances = open();
  expect(await allowances.get({ context })).toEqual({ ok: true, value: legacy });
  expect(await allowances.reserve(send({ operationId: "too-much-for-legacy", cents: 326 }))).toEqual(spendRequired);
  const within = { operationId: "legacy-limit", cents: 325 };
  expect(await allowances.reserve(send(within))).toEqual({ ok: true, value: reserved(within) });
  expect(await open().get({ context })).toEqual({ ok: true, value: { ...legacy, revision: 8 } });
 });

 it("preserves committed exposure when the observer throws", async () => {
  const allowances = open({ observer: { observe() { throw new Error("telemetry unavailable"); } } });
  const operation = { operationId: "observed-send", cents: 500 };
  expect(await allowances.reserve(send(operation))).toEqual({ ok: true, value: reserved(operation) });
  expect(await open().reserve(send({ operationId: "after-observer-failure", cents: 1 }))).toEqual(spendRequired);
 });

 it("reserves the original parsed ceiling when the input changes while SQL is queued", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const active = sqlite.port.transaction({ async work() {
   entered.resolve();
   await release.promise;
   return { ok: true, value: undefined };
  } });
  await entered.promise;
  const operation = { operationId: "queued-send", cents: 500 };
  const input = send(operation);
  const pending = open().reserve(input);
  input.quote.upperBound.minorUnits = 501;
  release.resolve();
  await active;
  expect(await pending).toEqual({ ok: true, value: reserved(operation) });
  expect(await open().reserve(send({ operationId: "after-queued-reserve", cents: 1 }))).toEqual(spendRequired);
 });

 it("rolls back a lost SQL compare-and-swap and allows the exact reservation on retry", async () => {
  sqlite.db.exec("CREATE TRIGGER suppress_allowance_update BEFORE UPDATE ON safety_state BEGIN SELECT RAISE(IGNORE); END");
  const operation = { operationId: "retry-after-cas", cents: 500 };
  expect(await open().reserve(send(operation))).toEqual({
   ok: false, error: { code: "unavailable", message: "Paid sending accounting unavailable", retryable: false, cause: "Error" },
  });
  expect(await open().get({ context })).toEqual({
   ok: true, value: { dailyLimit: usd({ cents: 500 }), timezone: "UTC", revision: 0 },
  });
  expect(financialEvidence()).toEqual([]);
  sqlite.db.exec("DROP TRIGGER suppress_allowance_update");
  expect(await open().reserve(send(operation))).toEqual({ ok: true, value: reserved(operation) });
 });

 // Regression: replaying identical settlement evidence is a no-op: no duplicate journal entry and no revision advance.
 it("deduplicates identical durable settlement evidence without advancing the revision", async () => {
  const operation = { operationId: "settled-send", cents: 500 };
  unwrap({ outcome: await open().reserve(send(operation)) });
  const settlement = { reservationId: operation.operationId, observationId: "provider-receipt", actual: usd({ cents: 250 }) };
  unwrap({ outcome: await open().settle({ context, settlement }) });
  const before = { journal: financialEvidence(), settings: await open().get({ context }) };
  expect(before.journal[1].value.evidence).toEqual({ context, settlement });
  expect(await open().settle({ context, settlement })).toEqual({ ok: true, value: undefined });
  expect({ journal: financialEvidence(), settings: await open().get({ context }) }).toEqual(before);
 });

 it("rejects a correction after the last available observation slot is committed", async () => {
  const operation = { operationId: "bounded-observations", cents: 500 };
  unwrap({ outcome: await open().reserve(send(operation)) });
  const base = { reservationId: operation.operationId, observationId: "seed-0", actual: usd({ cents: 0 }) };
  unwrap({ outcome: await open().settle({ context, settlement: base }) });
  const allowances = open();
  for (let index = 1; index < 999; index++) {
   unwrap({ outcome: await allowances.settle({ context, settlement: { ...base,
    observationId: "seed-" + index, correctsObservationId: "seed-" + (index - 1) } }) });
  }
  const final = { ...base, observationId: "final-observation", correctsObservationId: "seed-998", actual: usd({ cents: 500 }) };
  unwrap({ outcome: await open().settle({ context, settlement: final }) });
  const overflow = { ...base, observationId: "overflow", correctsObservationId: final.observationId };
  expect(await open().settle({ context, settlement: overflow })).toEqual({
   ok: false, error: { code: "limit_exceeded", message: "Paid sending observation capacity reached", retryable: false },
  });
  expect(financialEvidence().at(-1)?.value.evidence).toEqual({ context, settlement: final });
 });
 it("fails closed on corrupt accounting and restores the original allowance after repair", async () => {
  const allowance = { dailyLimit: usd({ cents: 315 }), timezone: "UTC", revision: 0 };
  const settings = unwrap({ outcome: await open().set({ context, settings: allowance }) });
  const { payload } = sqlite.db.prepare("SELECT payload FROM safety_state").get() as { payload: string };
  sqlite.db.prepare("UPDATE safety_state SET payload=?").run('{"timezone":"UTC","revision":1}');
  expect(await open().get({ context })).toEqual({
   ok: false, error: { code: "unavailable", message: "Paid sending accounting unavailable", retryable: false, cause: "Error" },
  });
  sqlite.db.prepare("UPDATE safety_state SET payload=?").run(payload);
  expect(await open().get({ context })).toEqual({ ok: true, value: settings });
 });
 it("denies a settings edit when the version cannot safely advance", async () => {
  const scopeKey = JSON.stringify(["paid-sending", context.scope.ownerId, context.scope.workspaceId]);
  const initial = { dailyLimit: usd({ cents: 500 }), timezone: "UTC", revision: Number.MAX_SAFE_INTEGER };
  sqlite.db.prepare("INSERT INTO safety_state (scope_key, version, payload) VALUES (?, ?, ?)").run(scopeKey, initial.revision, JSON.stringify(initial));
  const settings = { ...initial, dailyLimit: usd({ cents: 400 }) };
  expect(await open().set({ context, settings })).toEqual({
   ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false },
  });
  expect(await open().get({ context })).toEqual({ ok: true, value: initial });
  expect(financialEvidence()).toEqual([]);
 });
});

it.each(["memory", "sql"] as const)("rejects an unusable timezone when opening the %s paid-sending adapter", backend => {
 const dependencies = { clock: timing().clock, observer, timezone: "Invalid/Timezone" };
 const sqlite = backend === "sql" ? sqliteFixture() : undefined;
 try {
  expect(() => sqlite
   ? createSqlPaidSendingAllowances({ ...dependencies, db: sqlite.port })
   : createMemoryPaidSendingAllowances(dependencies),
  ).toThrow("Paid sending timezone required");
 } finally { sqlite?.close(); }
});

/** A SQL reserve can wait for the database lane; the gate stands in for that queue. */
async function queuedReserve(required: { fixture: ReturnType<typeof sqliteFixture>; request: ReturnType<typeof send>; queuedAt: number; runsAt: number }) {
 const time = timing({ now: required.queuedAt });
 let release!: () => void;
 const gate = new Promise<void>(resolve => { release = resolve; });
 const db: typeof required.fixture.port = { ...required.fixture.port, transaction: async input => { await gate; return required.fixture.port.transaction(input); } };
 const allowances = createSqlPaidSendingAllowances({ db, clock: time.clock, observer, timezone: "UTC" });
 const pending = allowances.reserve(required.request);
 time.setNow({ now: required.runsAt });
 release();
 return { allowances, outcome: await pending };
}

describe("paid-sending reserve queued behind another transaction", () => {
 it("refuses a quote that expired while it waited", async () => {
  const fixture = sqliteFixture();
  try {
   const queued = await queuedReserve({ fixture, request: send({ operationId: "expired", cents: 500 }), queuedAt: NOW, runsAt: NOW + 60_000 });
   expect(queued.outcome).toMatchObject(spendRequired);
  } finally { fixture.close(); }
 });
 it("charges the day it commits on, so that day admits nothing more", async () => {
  const fixture = sqliteFixture();
  const midnight = Date.parse("2026-10-02T00:00:00Z");
  const lasting = (required: { operationId: string }) => {
   const request = send({ operationId: required.operationId, cents: 500 });
   return { ...request, quote: { ...request.quote, expiresAt: midnight + 60_000 } };
  };
  try {
   const queued = await queuedReserve({ fixture, request: lasting({ operationId: "queued" }), queuedAt: midnight - 100, runsAt: midnight + 100 });
   expect(queued.outcome).toMatchObject({ ok: true, value: { dispatchDay: "UTC:2026-10-02" } });
   expect(await queued.allowances.reserve(lasting({ operationId: "second" }))).toMatchObject(spendRequired);
  } finally { fixture.close(); }
 });
});
