import { describe, expect, it, vi } from "vitest";
import { createSafetyService, createMemorySpendPolicy, createMemoryVerifiedEffectResolver, createMemoryPlatformLimitEvidence } from "../../index.js";
import { approve, capEvidence, capSettings, approver, context, createHarness, NOW, otherContext, spendRequest, unwrap } from "../fixtures.js";
import type { EffectRequest, FrozenDispatchRequest, PlatformLimitEvidence, PlatformLimitEvidencePort } from "../../index.js";
const currentRoom = { minorUnits: 600, currency: "USD" };
/** Exact authorization and financial authority are independent across both repositories. */
export function spendSuite(required: { backend: "memory" | "sql" }) {
 describe(`${required.backend} exact spend acceptance`, () => {
  it.each([
   { daily: 299, monthly: 900, message: "Workspace daily ad-spend cap: 2.99 USD left on 2026-10-01; this needs 3.00 USD" },
   { daily: 300, monthly: 599, message: "Workspace monthly ad-spend cap: 5.99 USD left on 2026-10; this needs 6.00 USD" },
  ])("returns the breached period and shows no approval card", async ({ daily, monthly, message }) => {
   const harness = createHarness(required);
   try {
    unwrap({ outcome: await harness.repo.setAdSpendCap({ context, settings: capSettings({ daily, monthly }) }) });
    expect(await harness.service().prepareApproval({ context, request: spendRequest() })).toMatchObject({ ok: false, error: { code: "limit_exceeded", message } });
    expect(await harness.confirmations.list({ context, query: { limit: 100 } })).toEqual({ ok: true, value: { items: [], cursor: null } });
   } finally { harness.close(); }
  });
  it("still presents a paused deployment and an exact card when spend fits the workspace cap", async () => {
   const harness = createHarness(required);
   try {
    const request = spendRequest();
    const paused: EffectRequest = { ...request, envelope: { ...request.envelope, operationId: "paused-deploy", effects: ["write"], moneyExposure: null, requiredLimit: null } };
    const service = harness.service({ requests: [request, paused] });
    unwrap({ outcome: await harness.repo.setAdSpendCap({ context, settings: capSettings({ daily: 1, monthly: 1 }) }) });
    expect(await service.prepareApproval({ context, request: paused })).toMatchObject({ ok: true, value: { operationId: "paused-deploy" } });
    unwrap({ outcome: await harness.repo.setAdSpendCap({ context, settings: capSettings({ daily: 300, monthly: 600, expectedRevision: 1 }) }) });
    expect(await service.prepareApproval({ context, request })).toMatchObject({ ok: true, value: { classification: "spend", allowedChoices: ["allow", "cancel"] } });
   } finally { harness.close(); }
  });
  it("keeps the whole lifetime budget reserved throughout its flight", async () => {
   const harness = createHarness(required);
   try {
    const flight = spendRequest();
    const request: EffectRequest = { ...flight, envelope: { ...flight.envelope,
     moneyExposure: { ...flight.envelope.moneyExposure!, lifetimeBudget: true } } };
    const service = harness.service({ requests: [request] });
    unwrap({ outcome: await harness.repo.setAdSpendCap({ context, settings: capSettings({ daily: 600, monthly: 1000 }) }) });
    const approved = await approve({ harness, service, request });
    unwrap({ outcome: await service.authorizeDispatch({ context, request: approved }) });
    harness.time.setNow({ now: NOW + 12 * 3_600_000 });
    expect(await harness.repo.getAdSpendCap({ context })).toMatchObject({
     ok: true, value: { usedToday: { minorUnits: 600 }, usedThisMonth: { minorUnits: 600 } },
    });
   } finally { harness.close(); }
  });
  it("charges cumulative account room for non-overlapping windows across connections", async () => {
   const harness = createHarness(required);
   try {
    const first = activationRequest({ operationId: "first-flight", connectionId: "first", start: NOW, end: NOW + 1000 });
    const second = activationRequest({ operationId: "second-flight", connectionId: "second", start: NOW + 2000, end: NOW + 3000 });
    let room = 1000, gap = false;
    const service = harness.service({ requests: [first, second], activation: args => activationEvidence({ ...args, room, now: harness.time.clock.now({}), gap }) });
    const approved = await approve({ harness, service, request: first });
    const competing = await approve({ harness, service, request: second });
    harness.time.setNow({ now: NOW + 1 });
    room = 800;
    expect(await service.authorizeDispatch({ context, request: approved })).toMatchObject({ ok: true, value: { accountCommitmentMinor: 600 } });
    expect(await service.prepareApproval({ context, request: second })).toMatchObject({ ok: false, error: { code: "limit_exceeded" } });
    const send = vi.fn();
    expect(await service.withDispatch({ context, request: competing, dispatch: send })).toMatchObject({ ok: false, error: { code: "limit_exceeded" } });
    gap = true;
    expect(await service.withDispatch({ context, request: approved, dispatch: send })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(send).not.toHaveBeenCalled();
   } finally { harness.close(); }
  });
  it("charges the full evidenced flight on both sides of DST and a workspace-local month boundary", async () => {
   const start = Date.parse("2026-10-31T23:59:00-07:00");
   const end = Date.parse("2026-11-02T00:01:00-08:00");
   const harness = createHarness({ ...required, now: start });
   try {
    const request = activationRequest({ operationId: "calendar-flight", connectionId: "first", start, end });
    const service = harness.service({ requests: [request], activation: args => activationEvidence({ ...args, room: 1000, now: harness.time.clock.now({}) }) });
    unwrap({ outcome: await harness.repo.setAdSpendCap({ context, settings: capSettings({ daily: 599, monthly: 600 }) }) });
    expect(await service.prepareApproval({ context, request })).toMatchObject({ ok: false, error: { code: "limit_exceeded" } });
    unwrap({ outcome: await harness.repo.setAdSpendCap({ context, settings: capSettings({ daily: 600, monthly: 600, expectedRevision: 1 }) }) });
    const approved = await approve({ harness, service, request });
    unwrap({ outcome: await service.authorizeDispatch({ context, request: approved }) });
    harness.time.setNow({ now: Date.parse("2026-11-01T12:00:00-08:00") });
    expect(await harness.repo.getAdSpendCap({ context })).toMatchObject({ ok: true, value: { usedToday: { minorUnits: 600 }, usedThisMonth: { minorUnits: 600 } } });
   } finally { harness.close(); }
  });
  it("requires an exact card for each distinct call; activation approval cannot authorize reallocation", async () => {
   const harness = createHarness(required);
   try {
    const first = spendRequest();
    const second = spendRequest({ operationId: "reallocation", arguments: { action: "reallocate", budget: 600 } });
    const service = harness.service({ requests: [first, second] });
    const frozen = await approve({ harness, service, request: first });
    expect((await service.authorizeDispatch({ context, request: frozen })).ok).toBe(true);
    expect((await service.authorizeDispatch({ context, request: { ...second, approvalId: frozen.approvalId, policyRevision: 0 } })).ok).toBe(false);
   } finally { harness.close(); }
  });
  it.each(["allow_chat", "always_allow"] as const)("rejects %s spend grants", async choice => {
   const harness = createHarness(required);
   try {
    const service = harness.service();
    const card = unwrap({ outcome: await service.prepareApproval({ context, request: spendRequest() }) });
    expect(card.allowedChoices).toEqual(["allow", "cancel"]);
    expect(await harness.confirmations.confirm({ context, approver, response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice } })).toMatchObject({ ok: false, error: { code: "forbidden", message: "Response differs from exact card or choices" } });
   } finally { harness.close(); }
  });
  it("presentation alone, forged card IDs, stale policy and cross-owner authority fail", async () => {
   const harness = createHarness(required);
   try {
    const service = harness.service();
    const request = spendRequest();
    const card = unwrap({ outcome: await service.prepareApproval({ context, request }) });
    const frozen = { ...request, approvalId: card.cardId, policyRevision: 0 };
    expect((await service.authorizeDispatch({ context, request: frozen })).ok).toBe(false);
    expect((await service.authorizeDispatch({ context, request: { ...frozen, approvalId: "forged" } })).ok).toBe(false);
    const approved = await approve({ harness, service, request });
    expect((await service.authorizeDispatch({ context, request: { ...approved, policyRevision: 1 } })).ok).toBe(false);
    expect((await service.authorizeDispatch({ context: otherContext, request: approved })).ok).toBe(false);
   } finally { harness.close(); }
  });
  it("captures precisely reviewed values at transport, rejecting tampered digests or arguments", async () => {
   const harness = createHarness(required);
   try {
    const service = harness.service();
    const frozen = await approve({ harness, service, request: spendRequest() });
    let captured: FrozenDispatchRequest | null = null;
    const result = await service.withDispatch({ context, request: frozen, dispatch: async input => { captured = input.request; return { ok: true, value: "sent" }; } });
    expect(result).toEqual({ ok: true, value: "sent" });
    expect(captured).toEqual(frozen);
    expect((await service.authorizeDispatch({ context, request: { ...frozen, arguments: { budget: 999 } } })).ok).toBe(false);
    expect((await service.authorizeDispatch({ context, request: { ...frozen, envelope: { ...frozen.envelope, argumentsDigest: "f".repeat(64) } } })).ok).toBe(false);
   } finally { harness.close(); }
  });
  it("freezes caller arguments before an asynchronous lock wait", async () => {
   const harness = createHarness(required);
   try {
    const service = harness.service();
    const frozen = await approve({ harness, service, request: spendRequest() });
    const lock = unwrap({ outcome: await harness.locks.acquire({ purpose: "dispatch", context, accountId: "account" }) });
    const pending = service.withDispatch({ context, request: frozen, dispatch: async input => ({ ok: true, value: input.request.arguments.budget }) });
    (frozen.arguments as Record<string, unknown>).budget = 999;
    unwrap({ outcome: await harness.locks.release(lock) });
    expect(await pending).toEqual({ ok: true, value: 600 });
   } finally { harness.close(); }
  });
  it("effect changes, missing bindings, and plugin hint downgrades fail closed", async () => {
   const harness = createHarness(required);
   try {
    const service = harness.service();
    const frozen = await approve({ harness, service, request: spendRequest() });
    const downgraded: EffectRequest = { ...spendRequest(), envelope: { ...frozen.envelope, effects: ["read"] } };
    expect((await service.prepareApproval({ context, request: downgraded })).ok).toBe(false);
    expect((await service.authorizeDispatch({ context, request: { ...frozen, pluginDigest: "d".repeat(64) } })).ok).toBe(false);
    const unknown = harness.service({ requests: [] });
    expect((await unknown.authorizeDispatch({ context, request: frozen })).ok).toBe(false);
   } finally { harness.close(); }
  });
  it.each([
   { label: "stale", change: { observedAt: NOW - 60_001 } },
   { label: "future", change: { observedAt: NOW + 1 } },
   { label: "currency", change: { amount: { minorUnits: 1000, currency: "EUR" } } },
   { label: "plugin", change: { pluginDigest: "e".repeat(64) } },
   { label: "account", change: { accountId: "other-account" } },
   { label: "semantics", change: { semantics: "average_budget" as const } },
   { label: "authority", change: { amount: { minorUnits: 2000, currency: "USD" } } },
   { label: "window", change: { window: { start: NOW + 1000, end: NOW + 2000 } } },
  ])("rejects $label cap evidence despite confirmed approval", async ({ change }) => {
   const harness = createHarness(required);
   try {
    const frozen = await approve({ harness, service: harness.service(), request: spendRequest() });
    const evidence: PlatformLimitEvidence = { ...capEvidence(), ...change };
    const service = harness.service({ evidence: [evidence] });
    expect((await service.authorizeDispatch({ context, request: frozen })).ok).toBe(false);
   } finally { harness.close(); }
  });
  it.each([
   { amount: 800, held: 0, reserved: 0, calls: 0 },
   { amount: 600, held: 0, reserved: 600, calls: 1 },
   { amount: 400, held: 250, reserved: 250, calls: 0 },
  ])("checks exposure of $amount against room of 600 with $held already held", async ({ amount, held, reserved, calls }) => {
   const harness = createHarness(required);
   try {
    const request = spendRequest({ amount });
    const separate = held > 0 ? spendRequest({ operationId: "separate-hold", amount: held }) : null;
    const requests = separate ? [request, separate] : [request];
    const review = harness.service({ requests });
    const frozen = await approve({ harness, service: review, request });
    const evidence = { ...capEvidence({ request }), amount: currentRoom };
    const service = harness.service({ requests, evidence: [evidence] });
    if (separate) {
     const hold = await approve({ harness, service: review, request: separate });
     unwrap({ outcome: await service.authorizeDispatch({ context, request: hold }) });
    }
    const dispatch = vi.fn(async () => ({ ok: true as const, value: "sent" }));
    const result = await service.withDispatch({ context, request: frozen, dispatch });
    expect(result).toMatchObject(calls ? { ok: true, value: "sent" } : { ok: false, error: { code: "limit_exceeded" } });
    expect(dispatch).toHaveBeenCalledTimes(calls);
    expect(await harness.repo.snapshot({ context, accountId: "account" })).toMatchObject({ ok: true, value: { reserved: { minorUnits: reserved } } });
   } finally { harness.close(); }
  });
  it("refuses replay of an 800 reservation against current room of 600 and retains the hold", async () => {
   const harness = createHarness(required);
   try {
    const request = spendRequest({ amount: 800 });
    const review = harness.service({ requests: [request] });
    const frozen = await approve({ harness, service: review, request });
    unwrap({ outcome: await review.authorizeDispatch({ context, request: frozen }) });
    const evidence = { ...capEvidence({ request }), amount: currentRoom };
    const service = harness.service({ requests: [request], evidence: [evidence] });
    const dispatch = vi.fn(async () => ({ ok: true as const, value: "sent" }));
    expect(await service.withDispatch({ context, request: frozen, dispatch })).toMatchObject({ ok: false, error: { code: "limit_exceeded" } });
    expect(dispatch).toHaveBeenCalledTimes(0);
    expect(await harness.repo.snapshot({ context, accountId: "account" })).toMatchObject({ ok: true, value: { reserved: { minorUnits: 800 } } });
   } finally { harness.close(); }
  });
  it.each([
   { observedAt: NOW + 1_000, expiresAt: NOW + 30_000 },
   { observedAt: NOW - 45_000, expiresAt: NOW + 15_000 },
  ])("replays a fitting hold once with expiry $expiresAt", async ({ observedAt, expiresAt }) => {
   const harness = createHarness(required);
   try {
    const request = spendRequest();
    const review = harness.service();
    const frozen = await approve({ harness, service: review, request });
    const original = unwrap({ outcome: await review.authorizeDispatch({ context, request: frozen }) });
    harness.time.setNow({ now: NOW + 1_000 });
    const evidence = { ...capEvidence({ request, now: observedAt }), amount: currentRoom };
    const service = harness.service({ requests: [request], evidence: [evidence] });
    const result = await service.withDispatch({ context, request: frozen, dispatch: async ({ permit, request }) => ({ ok: true, value: { permit, request } }) });
    expect(result).toEqual({ ok: true, value: { permit: { ...original, expiresAt }, request: frozen } });
    expect(await harness.repo.snapshot({ context, accountId: "account" })).toMatchObject({ ok: true, value: { reserved: { minorUnits: 600 } } });
   } finally { harness.close(); }
  });
  it("missing cap, revoked confirmation, or policy change prevents dispatch", async () => {
   const harness = createHarness(required);
   try {
    const frozen = await approve({ harness, service: harness.service(), request: spendRequest() });
    expect((await harness.service({ evidence: [] }).authorizeDispatch({ context, request: frozen })).ok).toBe(false);
    expect((await harness.service({ policyAllowed: false }).authorizeDispatch({ context, request: frozen })).ok).toBe(false);
    harness.confirmations.revoke({ context, cardId: frozen.approvalId });
    expect((await harness.service().authorizeDispatch({ context, request: frozen })).ok).toBe(false);
   } finally { harness.close(); }
  });
  it("concurrent exact approvals cannot jointly exceed authority", async () => {
   const harness = createHarness(required);
   try {
    const first = spendRequest({ operationId: "first" });
    const second = spendRequest({ operationId: "second" });
    const service = harness.service({ requests: [first, second] });
    const a = await approve({ harness, service, request: first });
    const b = await approve({ harness, service, request: second });
    const outcomes = await Promise.all([service.authorizeDispatch({ context, request: a }), service.authorizeDispatch({ context, request: b })]);
    expect(outcomes.filter(outcome => outcome.ok)).toHaveLength(1);
    expect(await harness.repo.snapshot({ context, accountId: "account" })).toMatchObject({ ok: true, value: { reserved: { minorUnits: 600 } } });
   } finally { harness.close(); }
  });
  it("normal mutation loses to completed halt and performs no transport effect", async () => {
   const harness = createHarness(required);
   try {
    const service = harness.service();
    const frozen = await approve({ harness, service, request: spendRequest() });
    unwrap({ outcome: await service.haltAccount({ context, adAccountId: "account" }) });
    let calls = 0;
    const result = await service.withDispatch({ context, request: frozen, dispatch: async () => { calls++; return { ok: true, value: undefined }; } });
    expect(result.ok).toBe(false);
    expect(calls).toBe(0);
   } finally { harness.close(); }
  });
  it("holds halt barrier through an in-flight transport handoff", async () => {
   const harness = createHarness(required);
   const entered = Promise.withResolvers<void>();
   const complete = Promise.withResolvers<void>();
   let dispatch: Promise<unknown> | undefined;
   let halt: Promise<unknown> | undefined;
   try {
    const service = harness.service();
    const frozen = await approve({ harness, service, request: spendRequest() });
    const delivering = service.withDispatch({ context, request: frozen, dispatch: async () => { entered.resolve(); await complete.promise; return { ok: true, value: "sent" }; } });
    dispatch = delivering;
    await Promise.race([entered.promise, delivering.then(() => { throw new Error("Dispatch completed before handoff"); })]);
    let halted = false;
    const halting = service.haltAccount({ context, adAccountId: "account" }).then(outcome => { halted = true; return outcome; });
    halt = halting;
    await Promise.resolve();
    expect(halted).toBe(false);
    complete.resolve();
    expect((await delivering).ok).toBe(true);
    expect((await halting).ok).toBe(true);
    expect((await service.authorizeDispatch({ context, request: frozen })).ok).toBe(false);
   } finally {
    complete.resolve();
    await Promise.allSettled([dispatch, halt]);
    harness.close();
   }
  });
  it("audit failure and boundary exceptions produce no transport call", async () => {
   const harness = createHarness(required);
   try {
    const frozen = await approve({ harness, service: harness.service(), request: spendRequest() });
    let calls = 0;
    const denied = await harness.service({ auditFail: true }).withDispatch({ context, request: frozen, dispatch: async () => { calls++; return { ok: true, value: undefined }; } });
    expect(denied.ok).toBe(false);
    expect(calls).toBe(0);
    const service = createSafetyService({ repo: harness.repo, clock: harness.time.clock, ids: harness.time.ids, confirmations: harness.confirmations, accountLocks: harness.locks, audit: harness.audit, policy: createMemorySpendPolicy({}), platformLimits: createMemoryPlatformLimitEvidence({}), effects: { ...createMemoryVerifiedEffectResolver({}), async resolve() { throw new Error("tainted secret"); } } });
    expect(await service.authorizeDispatch({ context, request: frozen })).toMatchObject({ ok: false, error: { code: "unavailable", message: "Safety dependency failed; reconcile any submitted operation" } });
   } finally { harness.close(); }
  });
  it("host-admitted read runs without owner confirmation; mixed read/write does not", async () => {
   const harness = createHarness(required);
   try {
    const request: EffectRequest = { ...spendRequest(), envelope: { ...spendRequest().envelope, accountId: null, effects: ["read"], moneyExposure: null, requiredLimit: null } };
    const service = harness.service({ requests: [request] });
    expect((await service.authorizeDispatch({ context, request: { ...request, approvalId: "read-only", policyRevision: 0 } })).ok).toBe(true);
    const mixed: EffectRequest = { ...request, envelope: { ...request.envelope, effects: ["read", "write"] } };
    expect((await harness.service({ requests: [mixed] }).prepareApproval({ context, request: mixed })).ok).toBe(false);
   } finally { harness.close(); }
  });
 });
}

function activationRequest(input: { operationId: string; connectionId: string; start: number; end: number }): EffectRequest {
 const { operationScope: _scope, ...request } = spendRequest({ operationId: input.operationId, window: { start: input.start, end: input.end } });
 const { moneyExposure, requiredLimit } = request.envelope;
 return { ...request, activation: { pluginId: "ads", reviewedRoom: requiredLimit!.amount }, envelope: { ...request.envelope, connectionId: input.connectionId,
  moneyExposure: { ...moneyExposure!, dailyCeiling: moneyExposure!.amount }, requiredLimit: { ...requiredLimit!, amount: moneyExposure!.amount, semantics: "maximum_billed", evidenceId: "a".repeat(64) } } };
}

async function activationEvidence({ request, room, now, gap }: { request: EffectRequest; room: number; now: number; gap?: boolean }):
 ReturnType<NonNullable<PlatformLimitEvidencePort["activation"]>> {
 const { accountId, connectionId, moneyExposure, requiredLimit } = request.envelope;
 const { window, amount } = moneyExposure!;
 return { ok: true, value: { accountId: accountId!, connectionId, pluginId: "ads", pluginDigest: request.pluginDigest,
  schemaFingerprint: request.schemaFingerprint, timezone: requiredLimit!.timezone, evidenceId: requiredLimit!.evidenceId,
  coverage: { ...window, start: window.start + (gap ? 1 : 0) }, dailyCeiling: amount, flightCeiling: amount,
  accountLimit: { scope: "account", semantics: "resettable_cumulative", cap: { currency: "USD", minorUnits: 1000 },
   room: { currency: "USD", minorUnits: room }, observedAt: now } } };
}
