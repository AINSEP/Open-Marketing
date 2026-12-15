import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSqlSafetyRepo } from "../index.js";
import type { DispatchAdmission, FrozenDispatchRequest } from "../index.js";
import { context, createHarness, generationRequest, NOW, otherContext, spendRequest, unwrap } from "./fixtures.js";

const overlap = { start: NOW - 1000, end: NOW + 1000 };
const spendingLimit = {
 ok: false, error: { code: "limit_exceeded", message: "Reserved exposure exceeds verified authority", retryable: false },
};

function exposure(required: {
 operationId: string; cents?: number; accountId?: string; currency?: string;
 window?: typeof overlap; arguments?: Record<string, unknown>;
}): FrozenDispatchRequest {
 const cents = required.cents ?? 600;
 const request = spendRequest({ operationId: required.operationId, amount: cents, arguments: required.arguments });
 return {
  ...request, approvalId: "approval:" + required.operationId, policyRevision: 0,
  envelope: {
   ...request.envelope, accountId: required.accountId ?? "account",
   moneyExposure: { amount: { currency: required.currency ?? "USD", minorUnits: cents }, window: required.window ?? overlap },
  },
 };
}

function admission(required: { window?: typeof overlap; currency?: string; expiresAt?: number } = {}): DispatchAdmission {
 return { maximum: { currency: required.currency ?? "USD", minorUnits: 1000 }, window: required.window ?? overlap, expiresAt: required.expiresAt ?? NOW + 60_000 };
}

for (const backend of ["memory", "sql"] as const) describe("safety repository port / " + backend, () => {
 let harness: ReturnType<typeof createHarness>;
 beforeEach(() => { harness = createHarness({ backend }); });
 afterEach(() => harness.close());

 it("caps seeded overlapping reservations at the exact verified amount", async () => {
  let seed = 1201;
  let remainder = 1000;
  for (let index = 0; index < 12; index++) {
   seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
   const cents = 1 + seed % 47;
   const request = exposure({ operationId: "part-" + index, cents });
   const permit = unwrap({ outcome: await harness.repo.reserve({ context, request, admission: admission() }) });
   expect(permit).toEqual({
    operationId: request.envelope.operationId, argumentsDigest: request.envelope.argumentsDigest, approvalId: request.approvalId,
    expiresAt: NOW + 60_000, reservationId: "fixture-" + (index + 1),
   });
   remainder -= cents;
  }
  const final = exposure({ operationId: "exact-cap", cents: remainder });
  expect(unwrap({ outcome: await harness.repo.reserve({ context, request: final, admission: admission() }) }).operationId).toBe("exact-cap");
  const tooMuch = exposure({ operationId: "over-cap", cents: 1 });
  expect(await harness.repo.reserve({ context, request: tooMuch, admission: admission() })).toEqual(spendingLimit);
  expect(await harness.repo.snapshot({ context, accountId: "account" })).toEqual({
   ok: true, value: {
    scope: context.scope, revision: 13, halted: false,
    reserved: { currency: "USD", minorUnits: 1000 }, settled: { currency: "USD", minorUnits: 0 },
   },
  });
 });

 it("excludes an exposure ending exactly where the next approved window starts", async () => {
  const earlier = { start: NOW - 2000, end: overlap.start };
  const prior = exposure({ operationId: "previous-window", cents: 1000, window: earlier });
  unwrap({ outcome: await harness.repo.reserve({ context, request: prior, admission: admission({ window: earlier }) }) });
  const next = exposure({ operationId: "adjacent-window", cents: 1000 });
  const permit = unwrap({ outcome: await harness.repo.reserve({ context, request: next, admission: admission() }) });
  expect(permit).toEqual({
   operationId: "adjacent-window", approvalId: next.approvalId, argumentsDigest: next.envelope.argumentsDigest,
   reservationId: "fixture-2", expiresAt: NOW + 60_000,
  });
 });

 it("excludes reserved exposure from other accounts in an overlapping window", async () => {
  const first = exposure({ operationId: "account-one", cents: 1000 });
  unwrap({ outcome: await harness.repo.reserve({ context, request: first, admission: admission() }) });
  const second = exposure({ operationId: "account-two", accountId: "separate-account", cents: 1000 });
  expect(unwrap({ outcome: await harness.repo.reserve({ context, request: second, admission: admission() }) }).operationId).toBe("account-two");
  expect(unwrap({ outcome: await harness.repo.snapshot({ context, accountId: "separate-account" }) }).reserved).toEqual({
   currency: "USD", minorUnits: 1000,
  });
 });

 const mismatchedAdmissions: { caseName: string; verified: DispatchAdmission }[] = [
  { caseName: "different currency", verified: admission({ currency: "EUR" }) },
  { caseName: "starts after the requested exposure", verified: admission({ window: { ...overlap, start: overlap.start + 1 } }) },
  { caseName: "ends before the requested exposure", verified: admission({ window: { ...overlap, end: overlap.end - 1 } }) },
  { caseName: "has no maximum", verified: { ...admission(), maximum: null } },
  { caseName: "has no window", verified: { ...admission(), window: null } },
 ];
 it.each(mismatchedAdmissions)("denies an admission that $caseName without retaining exposure", async ({ verified }) => {
  const request = exposure({ operationId: "bad-admission" });
  expect(await harness.repo.reserve({ context, request, admission: verified })).toEqual(spendingLimit);
  const snapshot = unwrap({ outcome: await harness.repo.snapshot({ context, accountId: "account" }) });
  expect(snapshot.reserved).toEqual({ currency: "USD", minorUnits: 0 });
 });

 it("rejects admission at its deadline and accepts fresh evidence for the same operation", async () => {
  const request = exposure({ operationId: "renew-evidence" });
  expect(await harness.repo.reserve({ context, request, admission: admission({ expiresAt: NOW }) })).toEqual({
   ok: false, error: { code: "expired", message: "Admission expired", retryable: false },
  });
  const permit = unwrap({ outcome: await harness.repo.reserve({ context, request, admission: admission() }) });
  expect(permit.expiresAt).toBe(NOW + 60_000);
 });

 it("requires reconciliation when an exact replay reaches the original permit deadline", async () => {
  const request = exposure({ operationId: "unreconciled" });
  unwrap({ outcome: await harness.repo.reserve({ context, request, admission: admission({ expiresAt: NOW + 1 }) }) });
  harness.time.setNow({ now: NOW + 1 });
  expect(await harness.repo.reserve({ context, request, admission: admission() })).toEqual({
   ok: false, error: { code: "expired", message: "Reservation expired; reconcile outcome", retryable: false },
  });
  expect(unwrap({ outcome: await harness.repo.snapshot({ context, accountId: "account" }) }).reserved).toEqual({
   currency: "USD", minorUnits: 600,
  });
 });

 it("admits a verified read on a locally halted account", async () => {
  unwrap({ outcome: await harness.repo.halt({ context, adAccountId: "account" }) });
  const seed = exposure({ operationId: "observe-halt" });
  const request: FrozenDispatchRequest = {
   ...seed, envelope: { ...seed.envelope, effects: ["read"], moneyExposure: null, requiredLimit: null },
  };
  expect(await harness.repo.reserve({ context, request, admission: { ...admission(), maximum: null, window: null } })).toEqual({
   ok: true, value: {
    operationId: request.envelope.operationId, argumentsDigest: request.envelope.argumentsDigest, approvalId: request.approvalId,
    expiresAt: NOW + 60_000, reservationId: "fixture-2",
   },
  });
 });

 it("rejects generation settings denominated outside USD", async () => {
  const before = unwrap({ outcome: await harness.repo.getGenerationAllowance({ context }) });
  expect(await harness.repo.setGenerationAllowance({ context, settings: { ...before, amount: { currency: "EUR", minorUnits: 900 } } })).toEqual({
   ok: false, error: { code: "invalid_input", message: "USD and a valid owner timezone are required", retryable: false },
  });
  expect(await harness.repo.getGenerationAllowance({ context })).toEqual({ ok: true, value: before });
 });

 it("rejects expired generation pricing and reserves with refreshed evidence", async () => {
  const { request, quote } = generationRequest().generation;
  const input = { context, request, expectedKind: "normal_write" as const, expectedRevision: 0 };
  expect(await harness.repo.reserveGeneration({ ...input, quote: { ...quote, expiresAt: NOW } })).toEqual({
   ok: false, error: { code: "expired", message: "Pricing evidence expired before dispatch", retryable: false },
  });
  expect(await harness.repo.reserveGeneration({ ...input, quote })).toEqual({
   ok: true, value: {
    reservationId: "fixture-1", operationId: request.operationId, quoteId: quote.quoteId,
    allowanceRevision: 0, dispatchDay: "America/Los_Angeles:2026-10-01", amount: quote.upperBound, kind: "normal_write",
   },
  });
 });

 it("rejects the allowance revision that changed between assessment and reservation", async () => {
  const generation = generationRequest().generation;
  const assessed = unwrap({ outcome: await harness.repo.assessGeneration({ context, ...generation }) });
  const settings = unwrap({ outcome: await harness.repo.getGenerationAllowance({ context }) });
  unwrap({ outcome: await harness.repo.setGenerationAllowance({ context, settings: { ...settings, amount: { currency: "USD", minorUnits: 900 } } }) });
  const input = { context, ...generation, expectedKind: "normal_write" as const };
  expect(await harness.repo.reserveGeneration({ ...input, expectedRevision: assessed.allowanceRevision })).toEqual({
   ok: false, error: { code: "conflict", message: "Allowance authority changed before reservation", retryable: false },
  });
  expect(unwrap({ outcome: await harness.repo.reserveGeneration({ ...input, expectedRevision: 1 }) }).allowanceRevision).toBe(1);
 });

 // Regression: reservation snapshots the validated request, admission and context before the queued transaction, so later caller edits cannot change what is reserved.
 it("reserves the invocation-time arguments while the repository transaction is queued", async () => {
  const args = { draft: { budget: 600 } };
  const request = exposure({ operationId: "queued-operation", arguments: args });
  const original = structuredClone(request);
  const verified = admission();
  const result = harness.repo.reserve({ context, request, admission: verified });
  args.draft.budget = 601;
  const permit = unwrap({ outcome: await result });
  expect(await harness.repo.reserve({ context, request: original, admission: verified })).toEqual({ ok: true, value: permit });
 });

 it("fails closed when a snapshot would sum commitments in different currencies", async () => {
  const dollar = exposure({ operationId: "usd-exposure", cents: 600 });
  unwrap({ outcome: await harness.repo.reserve({ context, request: dollar, admission: admission() }) });
  const euro = exposure({ operationId: "eur-exposure", currency: "EUR", cents: 600 });
  unwrap({ outcome: await harness.repo.reserve({ context, request: euro, admission: admission({ currency: "EUR" }) }) });
  expect(await harness.repo.snapshot({ context, accountId: "account" })).toEqual({
   ok: false, error: { code: "forbidden", message: "Snapshot currency or total is incomparable", retryable: false },
  });
 });

 it("returns the original halt receipt on repeated halt for an account", async () => {
  const input = { context, accountId: "account" };
  expect(await harness.repo.getHalt(input)).toEqual({
   ok: false, error: { code: "forbidden", message: "No local halt in scope", retryable: false },
  });
  const first = unwrap({ outcome: await harness.repo.halt({ context, adAccountId: input.accountId }) });
  expect(first).toEqual({ haltId: "fixture-1", adAccountId: "account", epoch: 1, remoteStatus: "pending" });
  expect(await harness.repo.halt({ context, adAccountId: input.accountId })).toEqual({ ok: true, value: first });
  expect(await harness.repo.getHalt(input)).toEqual({ ok: true, value: first });
 });

 it("rejects changed quote provenance when replaying a generation reservation", async () => {
  const generation = generationRequest().generation;
  const input = { context, ...generation, expectedKind: "normal_write" as const, expectedRevision: 0 };
  const original = unwrap({ outcome: await harness.repo.reserveGeneration(input) });
  expect(await harness.repo.reserveGeneration({ ...input, quote: { ...input.quote, pricingEvidenceId: "different-provenance" } })).toEqual({
   ok: false, error: { code: "conflict", message: "Generation operation has different quote or configuration", retryable: false },
  });
  expect(await harness.repo.reserveGeneration(input)).toEqual({ ok: true, value: original });
 });

 it("denies exact-spend generation without an enforceable upper bound", async () => {
  const generation = generationRequest({ status: "unknown" }).generation;
  const quote = { ...generation.quote, upperBound: null };
  const result = await harness.repo.reserveGeneration({ context, ...generation, quote, expectedKind: "exact_spend", expectedRevision: 0 });
  expect(result).toEqual({
   ok: false, error: { code: "forbidden", message: "No enforceable USD upper bound", retryable: false },
  });
  const view = unwrap({ outcome: await harness.repo.getGenerationAllowanceView({ context }) });
  expect(view.remaining).toEqual({ currency: "USD", minorUnits: 1000 });
 });
 it("reserves an explicitly approved provider-credit bound outside the USD allowance", async () => {
  const generation = generationRequest({ operationId: "credit-generation" }).generation;
  const credits = { currency: "XCR", minorUnits: 125 };
  const quote = { ...generation.quote, estimated: credits, upperBound: credits };
  const assessment = unwrap({ outcome: await harness.repo.assessGeneration({ context, ...generation, quote }) });
  expect(assessment).toMatchObject({ kind: "exact_spend", reason: "unknown_stale_or_incomparable_quote" });
  expect(await harness.repo.reserveGeneration({ context, ...generation, quote, expectedKind: "normal_write", expectedRevision: 0 })).toMatchObject({ ok: false, error: { code: "conflict" } });
  const reserved = unwrap({ outcome: await harness.repo.reserveGeneration({ context, ...generation, quote, expectedKind: "exact_spend", expectedRevision: 0 }) });
  expect(reserved).toMatchObject({ operationId: "credit-generation", amount: credits, kind: "exact_spend" });
  const view = unwrap({ outcome: await harness.repo.getGenerationAllowanceView({ context }) });
  expect(view.remaining).toEqual({ currency: "USD", minorUnits: 1000 });
 });
 it("denies a fractional exposure before it can change the account total", async () => {
  const request = exposure({ operationId: "fractional-exposure", cents: 600.5 });
  expect(await harness.repo.reserve({ context, request, admission: admission() })).toEqual({
   ok: false, error: { code: "invalid_input", message: "Verified admission required", retryable: false },
  });
  const snapshot = unwrap({ outcome: await harness.repo.snapshot({ context, accountId: "account" }) });
  expect(snapshot.reserved).toEqual({ currency: "USD", minorUnits: 0 });
 });

 it("fails closed when adding disjoint USD commitments would exceed safe integer precision", async () => {
  const bounds = [{ start: NOW - 1000, end: NOW }, { start: NOW, end: NOW + 1000 }];
  const maximum = { currency: "USD", minorUnits: Number.MAX_SAFE_INTEGER };
  for (const [index, window] of bounds.entries()) {
   const request = exposure({ operationId: "large-exposure-" + index, cents: maximum.minorUnits, window });
   unwrap({ outcome: await harness.repo.reserve({ context, request, admission: { ...admission({ window }), maximum } }) });
  }
  expect(await harness.repo.snapshot({ context, accountId: "account" })).toEqual({
   ok: false, error: { code: "forbidden", message: "Snapshot currency or total is incomparable", retryable: false },
  });
 });
 const forged = { ...context, principal: { kind: "owner" as const, ownerId: "forged-owner" } };
 const scopeCases = [
  { operation: "allowance view", attempt: () => harness.repo.getGenerationAllowanceView({ context: forged }) },
  { operation: "account snapshot", attempt: () => harness.repo.snapshot({ context: forged, accountId: "account" }) },
  { operation: "account halt", attempt: () => harness.repo.halt({ context: forged, adAccountId: "account" }) },
  { operation: "halt lookup", attempt: () => harness.repo.getHalt({ context: forged, accountId: "account" }) },
  { operation: "allowance lookup", attempt: () => harness.repo.getGenerationAllowance({ context: forged }) },
  { operation: "generation assessment", attempt: () => harness.repo.assessGeneration({ context: forged, ...generationRequest().generation }),
   message: "Invalid generation request" },
  { operation: "generation reservation lookup", attempt: () => harness.repo.getGenerationReservation({ context: forged, reservationId: "reservation" }) },
 ];
 it.each(scopeCases)("denies $operation for a contradictory authenticated owner", async ({ attempt, message }) => {
  expect(await attempt()).toEqual({
   ok: false, error: { code: "invalid_input", message: message ?? "Invalid context", retryable: false },
  });
 });

 it("denies a fractional generation settlement while keeping the outstanding reservation", async () => {
  const generation = generationRequest({ amount: 440 }).generation;
  const permit = unwrap({ outcome: await harness.repo.reserveGeneration({
   context, ...generation, expectedRevision: 0, expectedKind: "normal_write",
  }) });
  const settlement = { reservationId: permit.reservationId, observationId: "fraction", actual: { currency: "USD", minorUnits: 50.1 } };
  expect(await harness.repo.settleGeneration({ context, settlement })).toEqual({
   ok: false, error: { code: "invalid_input", message: "Invalid settlement", retryable: false },
  });
  const view = unwrap({ outcome: await harness.repo.getGenerationAllowanceView({ context }) });
  expect(view.remaining).toEqual({ currency: "USD", minorUnits: 560 });
 });

 it("leaves the generation allowance unchanged when an agent attempts an edit", async () => {
  const agent = { ...context, principal: { kind: "agent" as const, agentInstanceId: "agent", runId: "run" } };
  const original = unwrap({ outcome: await harness.repo.getGenerationAllowance({ context }) });
  const settings = { ...original, amount: { currency: "USD", minorUnits: 425 } };
  expect(await harness.repo.setGenerationAllowance({ context: agent, settings })).toEqual({
   ok: false, error: { code: "forbidden", message: "Allowance setting requires scoped owner", retryable: false },
  });
  expect(await harness.repo.getGenerationAllowance({ context })).toEqual({ ok: true, value: original });
 });

 it("reports zero monetary exposure for an account with only a read permit", async () => {
  const seed = exposure({ operationId: "no-charge-read" });
  const request: FrozenDispatchRequest = {
   ...seed, envelope: { ...seed.envelope, effects: ["read"], moneyExposure: null, requiredLimit: null },
  };
  unwrap({ outcome: await harness.repo.reserve({ context, request, admission: { ...admission(), maximum: null, window: null } }) });
  expect(await harness.repo.snapshot({ context, accountId: "account" })).toEqual({
   ok: true, value: {
    scope: context.scope, revision: 1, halted: false,
    reserved: { currency: "USD", minorUnits: 0 }, settled: { currency: "USD", minorUnits: 0 },
   },
  });
 });
});

describe("durable safety repository", () => {
 let harness: ReturnType<typeof createHarness>;
 beforeEach(() => { harness = createHarness({ backend: "sql" }); });
 afterEach(() => harness.close());

 function open() {
  return createSqlSafetyRepo({ ...harness.time, db: harness.sqlite!.port, observer: { observe() {} } });
 }

 function journal() {
  const rows = harness.sqlite!.db.prepare("SELECT sequence, payload FROM safety_journal ORDER BY sequence").all() as {
   sequence: number; payload: string;
  }[];
  return rows.map(row => ({ sequence: row.sequence, entry: JSON.parse(row.payload) }));
 }

 it("round-trips a dispatch permit without appending evidence on an exact replay", async () => {
  const request = exposure({ operationId: "persistent-permit" });
  const input = { context, request, admission: admission() };
  const permit = unwrap({ outcome: await open().reserve(input) });
  expect(await open().reserve(input)).toEqual({ ok: true, value: permit });
  expect(journal()).toEqual([{ sequence: 1, entry: {
   kind: "dispatch_reserved", operationId: request.envelope.operationId, at: NOW,
   correlationId: context.correlationId, traceId: context.traceId, runId: context.runId, value: permit,
  } }]);
 });

 it("round-trips corrected generation cost without duplicating evidence on replay", async () => {
  const generation = generationRequest().generation;
  const reservation = unwrap({ outcome: await open().reserveGeneration({
   context, ...generation, expectedKind: "normal_write", expectedRevision: 0,
  }) });
  const first = { reservationId: reservation.reservationId, observationId: "initial", actual: { currency: "USD", minorUnits: 300 } };
  const correction = { ...first, observationId: "corrected", correctsObservationId: first.observationId, actual: { currency: "USD", minorUnits: 200 } };
  unwrap({ outcome: await open().settleGeneration({ context, settlement: first }) });
  unwrap({ outcome: await open().settleGeneration({ context, settlement: correction }) });
  unwrap({ outcome: await open().settleGeneration({ context, settlement: correction }) });
  expect(journal().map(({ sequence, entry }) => [sequence, entry.kind, entry.value])).toEqual([
   [1, "generation_reserved", reservation],
   [2, "generation_cost_observed", first],
   [3, "generation_cost_observed", correction],
  ]);
  const view = unwrap({ outcome: await open().getGenerationAllowanceView({ context }) });
  expect(view.remaining).toEqual({ currency: "USD", minorUnits: 800 });
  expect(await open().getGenerationReservation({ context: otherContext, reservationId: reservation.reservationId })).toEqual({
   ok: false, error: { code: "forbidden", message: "No generation reservation in scope", retryable: false },
  });
 });
 it("restores the exact generation reservation in the owning workspace", async () => {
  const { request, quote } = generationRequest({ operationId: "reopen-generation", amount: 465 }).generation;
  const permit = unwrap({ outcome: await open().reserveGeneration({
   context, request, quote, expectedKind: "normal_write", expectedRevision: 0,
  }) });
  const expected = {
   reservationId: "fixture-1", operationId: request.operationId, quoteId: quote.quoteId,
   dispatchDay: "America/Los_Angeles:2026-10-01", allowanceRevision: 0, kind: "normal_write",
   amount: { currency: "USD", minorUnits: 465 },
  };
  expect(await open().getGenerationReservation({ context, reservationId: permit.reservationId })).toEqual({ ok: true, value: expected });
  const foreign = { ...context, scope: { ...context.scope, workspaceId: "other-workspace" } };
  expect(await open().getGenerationReservation({ context: foreign, reservationId: permit.reservationId })).toEqual({
   ok: false, error: { code: "forbidden", message: "No generation reservation in scope", retryable: false },
  });
 });
});
