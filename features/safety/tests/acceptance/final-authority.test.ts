import { expect, it } from "vitest";
import { createMemoryConfirmationExchange, createSqlConfirmationExchange, createMemoryPlatformLimitEvidence, createMemorySpendPolicy, createMemoryVerifiedEffectResolver, createSafetyService } from "../../index.js";
import { approve, capEvidence, context, createHarness, spendRequest } from "../fixtures.js";
function confirmationStore({ harness, ttlMs }: { harness: ReturnType<typeof createHarness>; ttlMs: number }) {
 return harness.sqlite
  ? createSqlConfirmationExchange({ ...harness.time, db: harness.sqlite.port, ttlMs })
  : createMemoryConfirmationExchange({ ...harness.time, ttlMs });
}

for (const backend of ["memory", "sql"] as const) {
 it.each([10, 11])(`${backend}: authority expiring during the reservation prevents transport handoff at %i ms`, async elapsed => {
  const harness = createHarness({ backend });
  try {
   const confirmations = confirmationStore({ harness, ttlMs: 10 });
   const request = spendRequest();
   const repo = { ...harness.repo, async reserve(input: Parameters<typeof harness.repo.reserve>[0]) {
    const result = await harness.repo.reserve(input);
    harness.time.setNow({ now: harness.time.clock.now({}) + elapsed });
    return result;
   } };
   const service = createSafetyService({ repo, confirmations, clock: harness.time.clock, ids: harness.time.ids, accountLocks: harness.locks, audit: harness.audit, policy: createMemorySpendPolicy({}), effects: createMemoryVerifiedEffectResolver({ effects: [{ scope: context.scope, request, envelope: request.envelope }] }), platformLimits: createMemoryPlatformLimitEvidence({ evidence: [{ scope: context.scope, evidence: capEvidence() }] }) });
   const frozen = await approve({ harness: { confirmations }, service, request });
   if (harness.sqlite) {
    const cards = harness.sqlite.db.prepare("SELECT card_id FROM safety_confirmations").all();
    expect(cards).toEqual([{ card_id: frozen.approvalId }]);
   }
   let calls = 0;
   expect(await service.withDispatch({ context, request: frozen, dispatch: async () => { calls++; return { ok: true, value: "sent" }; } }))
    .toMatchObject({ ok: false, error: { code: "expired" } });
   expect(calls).toBe(0);
   expect(await harness.repo.snapshot({ context, accountId: "account" })).toMatchObject({ ok: true, value: {
    reserved: { minorUnits: 600, currency: "USD" }, settled: { minorUnits: 0, currency: "USD" },
   } });
  } finally { harness.close(); }
 });
 it.each([10, 11])(`${backend}: an expired permit after reservation prevents transport handoff at %i ms`, async elapsed => {
  const harness = createHarness({ backend });
  try {
   const confirmations = confirmationStore({ harness, ttlMs: 1_000 });
   const request = spendRequest();
   const repo = { ...harness.repo, async reserve(input: Parameters<typeof harness.repo.reserve>[0]) {
    const result = await harness.repo.reserve(input);
    harness.time.setNow({ now: harness.time.clock.now({}) + elapsed });
    return result;
   } };
   const service = createSafetyService({ repo, confirmations, clock: harness.time.clock, ids: harness.time.ids, accountLocks: harness.locks, audit: harness.audit, policy: createMemorySpendPolicy({}), effects: createMemoryVerifiedEffectResolver({ effects: [{ scope: context.scope, request, envelope: request.envelope }] }), platformLimits: createMemoryPlatformLimitEvidence({ evidence: [{ scope: context.scope, evidence: capEvidence() }] }) }, { permitTtlMs: 10 });
   const frozen = await approve({ harness: { confirmations }, service, request });
   if (harness.sqlite) {
    const cards = harness.sqlite.db.prepare("SELECT card_id FROM safety_confirmations").all();
    expect(cards).toEqual([{ card_id: frozen.approvalId }]);
   }
   let calls = 0;
   expect(await service.withDispatch({ context, request: frozen, dispatch: async () => { calls++; return { ok: true, value: "sent" }; } }))
    .toMatchObject({ ok: false, error: { code: "expired" } });
   expect(calls).toBe(0);
  } finally { harness.close(); }
 });
}
