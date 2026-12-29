import { expect, it } from "vitest";
import { createCampaignService } from "../index.js";
import type { CampaignJobPort, CampaignReadback, CampaignReceipt, LaunchReceipt } from "../index.js";
import { prepareCreation } from "../src/create.js";
import { context, fixture, flight, otherContext, request, revisionDigest, value } from "./fixtures.js";

const invalid = { ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false } } as const;
const unavailable = { ok: false, error: { code: "unavailable", message: "Adapter transport interrupted", retryable: true } } as const;
const expired = { ok: false, error: { code: "expired", message: "Flight ended before dispatch", retryable: false } } as const;
const cancelled = { ok: false, error: { code: "cancelled", message: "Campaign call cancelled", retryable: false } } as const;

async function queuedLaunch(options: { launch?: "unknown" } = {}) {
  const env = await fixture(options);
  const saved = value({ outcome: await env.service.createPaused({ context, draft: env.draft }) });
  const exact = value({ outcome: await env.service.proposeLaunch({ context, campaignId: saved.campaignId, flight }) });
  const approved = request({ proposal: exact });
  value({ outcome: env.safety.approve({ context, proposal: exact, approvalId: approved.approvalId }) });
  value({ outcome: await env.service.launch({ context, request: approved }) });
  return { ...env, saved, exact, approved, operation: { context, operationId: approved.operationId } };
}

async function queuedCreation() {
  const env = await fixture();
  const saved = value({ outcome: await prepareCreation({ dependencies: env, input: { context, draft: env.draft } }) });
  return { ...env, saved, operation: { context, operationId: env.draft.operationId } };
}

async function partialCreation() {
  const env = await fixture({ creation: "partial" });
  const saved = value({ outcome: await env.service.createPaused({ context, draft: env.draft }) });
  return { ...env, saved, operation: { context, operationId: env.draft.operationId } };
}

type Creation = Awaited<ReturnType<typeof queuedCreation>>;
type Launch = Awaited<ReturnType<typeof queuedLaunch>>;

async function provider(required: { env: Creation | Launch }) {
  const { env } = required;
  return value({ outcome: await env.capabilities.readState({
    ...env.operation, campaignId: env.saved.campaignId, connectionId: env.draft.connectionId, accountId: env.draft.accountId,
  }) });
}

async function status(required: { env: Creation | Launch }) {
  const { env } = required;
  return value({ outcome: await env.jobs.get(env.operation) })?.status;
}

function audit(required: { env: Creation | Launch }) {
  return required.env.audit.entries({}).filter(entry => entry.operationId === required.env.operation.operationId)
    .map(entry => entry.outcome);
}

function receipt(required: { env: Creation | Launch; status: LaunchReceipt["status"] }) {
  return { ok: true, value: { operationId: required.env.operation.operationId, status: required.status } };
}

it.each(["dispatch", "reconcile"] as const)("%s rejects a malformed operation key", async entry => {
  const env = await fixture();
  expect(await env.service[entry]({ context, operationId: "" })).toEqual(invalid);
});

it.each(["dispatch", "reconcile"] as const)("%s propagates a failed outbox read and proceeds after recovery", async entry => {
  const env = await queuedLaunch();
  let connected = false;
  const jobs: typeof env.jobs = { ...env.jobs, async get(input, options) {
    if (!connected && input.operationId === env.operation.operationId) return unavailable;
    return env.jobs.get(input, options);
  } };
  const service = createCampaignService({ ...env, jobs });

  expect(await service[entry](env.operation)).toEqual(unavailable);
  expect(await status({ env })).toBe("queued");
  connected = true;
  expect(await service[entry](env.operation)).toEqual(receipt({ env, status: entry === "dispatch" ? "submitted" : "pending" }));
});

it.each(["dispatch", "reconcile"] as const)("%s refuses an existing operation from a different workspace", async entry => {
  const env = await queuedLaunch();

  expect(await env.service[entry]({ ...env.operation, context: otherContext })).toEqual({
    ok: false, error: { code: "forbidden", message: "Operation unavailable in scope", retryable: false },
  });
  expect(await status({ env })).toBe("queued");
  expect((await provider({ env })).state.state).toBe("paused");
});

it("replays the submitted receipt even after the campaign's eligibility changes", async () => {
  const env = await queuedLaunch();
  expect(await env.service.dispatch(env.operation)).toEqual(receipt({ env, status: "submitted" }));
  env.setTime({ now: flight.window.end });

  expect(await env.service.dispatch(env.operation)).toEqual(receipt({ env, status: "submitted" }));
  expect((await provider({ env })).state.state).toBe("active");
  expect(audit({ env })).toEqual(["submitted"]);
});

it("leaves a stale creative intent queued so a valid retry can still claim it", async () => {
  const env = await queuedLaunch();
  value({ outcome: env.assets.put({ context, creativeId: "creative-1", revisionDigest: "b".repeat(64) }) });

  expect(await env.service.dispatch(env.operation)).toEqual({
    ok: false, error: { code: "conflict", message: "Creative revisions changed", retryable: false },
  });
  expect(await status({ env })).toBe("queued");
  expect((await provider({ env })).state.state).toBe("paused");
  value({ outcome: env.assets.put({ context, creativeId: "creative-1", revisionDigest }) });
  expect(await env.service.dispatch(env.operation)).toEqual(receipt({ env, status: "submitted" }));
});

it("propagates a claim failure while keeping the queued launch eligible for retry", async () => {
  const env = await queuedLaunch();
  let connected = false;
  const jobs: CampaignJobPort = { ...env.jobs, async claim(input, options) {
    if (!connected && input.operationId === env.operation.operationId) return unavailable;
    return env.jobs.claim(input, options);
  } };
  const service = createCampaignService({ ...env, jobs });

  expect(await service.dispatch(env.operation)).toEqual(unavailable);
  expect(await status({ env })).toBe("queued");
  expect((await provider({ env })).state.state).toBe("paused");
  connected = true;
  expect(await service.dispatch(env.operation)).toEqual(receipt({ env, status: "submitted" }));
});

it("rejects a claim that switches the job to another workspace", async () => {
  const env = await queuedLaunch();
  const jobs: CampaignJobPort = { ...env.jobs, async claim(input, options) {
    const result = await env.jobs.claim(input, options);
    if (!result.ok || !result.value) return result;
    return { ok: true, value: { ...result.value, scope: otherContext.scope } };
  } };

  expect(await createCampaignService({ ...env, jobs }).dispatch(env.operation)).toEqual({
    ok: false, error: { code: "forbidden", message: "Job scope mismatch", retryable: false },
  });
  expect(await status({ env })).toBe("dispatching");
  expect((await provider({ env })).state.state).toBe("paused");
});

const claimRaceCases = [
  { followup: "latest receipt", expected: { ok: true, value: { operationId: "launch-1", status: "submitted" } } },
  { followup: "read error", expected: unavailable },
  { followup: "missing row", expected: { ok: false, error: { code: "unavailable", message: "Claimed operation disappeared", retryable: false } } },
] as const;

it.each(claimRaceCases)("returns the $followup after losing a competing claim", async ({ followup, expected }) => {
  const env = await queuedLaunch();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let lost = false;
  const jobs: CampaignJobPort = { ...env.jobs, async claim(input, options) {
    entered.resolve();
    await resume.promise;
    const result = await env.jobs.claim(input, options);
    lost = result.ok && result.value === null;
    return result;
  }, async get(input, options) {
    const result = await env.jobs.get(input, options);
    if (!lost || input.operationId !== env.operation.operationId || !result.ok) return result;
    if (followup === "read error") return unavailable;
    if (followup === "missing row") return { ok: true, value: null };
    return result;
  } };

  const contender = createCampaignService({ ...env, jobs }).dispatch(env.operation);
  await entered.promise;
  const winner = await env.service.dispatch(env.operation);
  resume.resolve();

  expect(winner).toEqual(receipt({ env, status: "submitted" }));
  expect(await contender).toEqual(expected);
  expect((await provider({ env })).state.state).toBe("active");
  expect(audit({ env })).toEqual(["submitted"]);
});

it("rejects a claim that substitutes a different exact approval", async () => {
  const env = await queuedLaunch();
  const approvalId = "replacement-approval";
  value({ outcome: env.safety.approve({ context, proposal: env.exact, approvalId }) });
  const jobs: CampaignJobPort = { ...env.jobs, async claim(input, options) {
    const result = await env.jobs.claim(input, options);
    if (!result.ok || result.value?.intent.kind !== "launch") return result;
    return { ok: true, value: { ...result.value, intent: {
      ...result.value.intent, request: { ...result.value.intent.request, approvalId },
    } } };
  } };

  expect(await createCampaignService({ ...env, jobs }).dispatch(env.operation)).toEqual({
    ok: false, error: { code: "conflict", message: "Claimed intent differs from queued intent", retryable: false },
  });
  expect((await provider({ env })).state.state).toBe("paused");
  expect(await status({ env })).toBe("dispatching");
});

it("keeps a claimed launch unknown when its flight expires during claim", async () => {
  const env = await queuedLaunch();
  const jobs: CampaignJobPort = { ...env.jobs, async claim(input, options) {
    const result = await env.jobs.claim(input, options);
    if (result.ok && result.value?.operationId === env.operation.operationId) env.setTime({ now: flight.window.end });
    return result;
  } };
  const service = createCampaignService({ ...env, jobs });

  expect(await service.dispatch(env.operation)).toEqual(expired);
  expect(await status({ env })).toBe("unknown");
  expect(await service.dispatch(env.operation)).toEqual(receipt({ env, status: "unknown" }));
  expect((await provider({ env })).state.state).toBe("paused");
  expect(audit({ env })).toEqual(["unknown"]);
});

it("records uncertainty when the provider throws after creating a paused campaign", async () => {
  const env = await queuedCreation();
  const capabilities: typeof env.capabilities = { ...env.capabilities, async createPaused(input, options) {
    const result = await env.capabilities.createPaused(input, options);
    if (result.ok && input.campaignId === env.saved.campaignId) throw new Error("Write acknowledgement lost");
    return result;
  } };

  expect(await createCampaignService({ ...env, capabilities }).dispatch(env.operation)).toEqual({
    ok: false, error: { code: "unavailable", message: "Claimed campaign dispatch unavailable", retryable: false, cause: "Error" },
  });
  expect((await provider({ env })).state.state).toBe("paused");
  expect(await status({ env })).toBe("unknown");
  expect(audit({ env })).toEqual(["unknown"]);
});

it.each([
  { outcome: "submitted", providerState: "active" },
  { outcome: "unknown", providerState: "paused" },
] as const)("persists $outcome when the vendor state is $providerState", async ({ outcome, providerState }) => {
  const env = await queuedLaunch(outcome === "unknown" ? { launch: "unknown" } : {});

  expect(await env.service.dispatch(env.operation)).toEqual(receipt({ env, status: outcome }));
  expect(await status({ env })).toBe(outcome);
  expect((await provider({ env })).state.state).toBe(providerState);
  expect(audit({ env })).toEqual([outcome]);
});

const launchAcknowledgements = [
  { acknowledgement: "malformed", value: { status: "live" } as unknown as LaunchReceipt, expected: invalid },
  { acknowledgement: "wrong-operation", value: { operationId: "other-launch", status: "submitted" }, expected: {
    ok: false, error: { code: "conflict", message: "Provider returned another operation", retryable: false },
  } },
] as const;

it.each(launchAcknowledgements)("keeps launch uncertain after a $acknowledgement vendor acknowledgement", async ({ value: supplied, expected }) => {
  const env = await queuedLaunch();
  const capabilities: typeof env.capabilities = { ...env.capabilities, async launch(input, options) {
    const result = await env.capabilities.launch(input, options);
    return result.ok && input.request.operationId === env.operation.operationId ? { ok: true as const, value: supplied } : result;
  } };

  expect(await createCampaignService({ ...env, capabilities }).dispatch(env.operation)).toEqual(expected);
  expect((await provider({ env })).state.state).toBe("active");
  expect(await status({ env })).toBe("unknown");
  expect(audit({ env })).toEqual(["unknown"]);
});

const creationAcknowledgements = [
  { acknowledgement: "malformed", value: { desiredState: "active" } as unknown as CampaignReceipt, expected: invalid },
  { acknowledgement: "wrong-campaign", value: { campaignId: "other-campaign", desiredState: "paused", observedState: "paused" }, expected: {
    ok: false, error: { code: "conflict", message: "Provider returned another campaign", retryable: false },
  } },
] as const;

it.each(creationAcknowledgements)("keeps paused creation uncertain after a $acknowledgement vendor acknowledgement", async ({ value: supplied, expected }) => {
  const env = await queuedCreation();
  const capabilities: typeof env.capabilities = { ...env.capabilities, async createPaused(input, options) {
    const result = await env.capabilities.createPaused(input, options);
    return result.ok && input.campaignId === env.saved.campaignId ? { ok: true as const, value: supplied } : result;
  } };

  expect(await createCampaignService({ ...env, capabilities }).dispatch(env.operation)).toEqual(expected);
  expect((await provider({ env })).state.state).toBe("paused");
  expect(await status({ env })).toBe("unknown");
  expect(audit({ env })).toEqual(["unknown"]);
});

it.each(["finish", "audit"] as const)("returns a dispatch %s failure without replaying the vendor effect", async failingPort => {
  const env = await queuedLaunch();
  const jobs: CampaignJobPort = { ...env.jobs, async finish(input, options) {
    if (failingPort === "finish" && input.operationId === env.operation.operationId) return unavailable;
    return env.jobs.finish(input, options);
  } };
  const auditPort: typeof env.audit = { ...env.audit, async record(input, options) {
    if (failingPort === "audit" && input.operationId === env.operation.operationId) return unavailable;
    return env.audit.record(input, options);
  } };
  const service = createCampaignService({ ...env, jobs, audit: auditPort });
  const storedStatus = failingPort === "finish" ? "dispatching" : "submitted";

  expect(await service.dispatch(env.operation)).toEqual(unavailable);
  expect((await provider({ env })).state.state).toBe("active");
  expect(await status({ env })).toBe(storedStatus);
  expect(await service.dispatch(env.operation)).toEqual(receipt({ env, status: storedStatus === "submitted" ? "submitted" : "unknown" }));
  expect(audit({ env })).toEqual([]);
});

it("persists a launch acknowledgement and audit after the caller's deadline elapses", async () => {
  const env = await queuedLaunch();
  const controller = new AbortController();
  const capabilities: typeof env.capabilities = { ...env.capabilities, async launch(input, options) {
    const result = await env.capabilities.launch(input, options);
    if (result.ok) controller.abort(new DOMException("Dispatch deadline elapsed", "TimeoutError"));
    return result;
  } };
  const service = createCampaignService({ ...env, capabilities });

  expect(await service.dispatch(env.operation, { signal: controller.signal })).toEqual(receipt({ env, status: "submitted" }));
  expect(await status({ env })).toBe("submitted");
  expect((await provider({ env })).state.state).toBe("active");
  expect(audit({ env })).toEqual(["submitted"]);
});

it("keeps a queued launch pending when reconciliation is requested before its dispatch", async () => {
  const env = await queuedLaunch();

  expect(await env.service.reconcile(env.operation)).toEqual(receipt({ env, status: "pending" }));
  expect(await status({ env })).toBe("queued");
  expect((await provider({ env })).state.state).toBe("paused");
  expect(audit({ env })).toEqual([]);
});

const readbackFailures = [
  { evidence: "transport failure", expected: unavailable },
  { evidence: "malformed hierarchy", expected: invalid },
  { evidence: "wrong campaign", expected: {
    ok: false, error: { code: "conflict", message: "Readback campaign mismatch", retryable: false },
  } },
] as const;

it.each(readbackFailures)("preserves existing uncertainty when reconciliation gets $evidence", async ({ evidence, expected }) => {
  const env = await partialCreation();
  const capabilities: typeof env.capabilities = { ...env.capabilities, async readState(input, options) {
    const result = await env.capabilities.readState(input, options);
    if (!result.ok || input.campaignId !== env.saved.campaignId) return result;
    if (evidence === "transport failure") return unavailable;
    if (evidence === "malformed hierarchy") return { ok: true as const, value: { ...result.value, hierarchy: null } as unknown as CampaignReadback };
    return { ok: true as const, value: { ...result.value, state: { ...result.value.state, campaignId: "other-campaign" } } };
  } };
  const service = createCampaignService({ ...env, capabilities });

  expect(await service.reconcile(env.operation)).toEqual(expected);
  expect(await status({ env })).toBe("unknown");
  expect(value({ outcome: await env.repo.get({ context, campaignId: env.saved.campaignId }) })?.receipt.observedState).toBe("unknown");
  expect(audit({ env })).toEqual(["unknown"]);
});

it("promotes a partially created campaign only after matching complete paused readback", async () => {
  const env = await partialCreation();
  const readback = await provider({ env });
  const read = { context, campaignId: env.saved.campaignId };

  value({ outcome: env.capabilities.setReadback({ context, readback: { ...readback, complete: true } }) });
  expect(await env.service.reconcile(env.operation)).toEqual(receipt({ env, status: "submitted" }));
  expect(await status({ env })).toBe("submitted");
  expect(value({ outcome: await env.repo.get(read) })?.observation)
    .toEqual({ ...readback.state, state: "paused" });
  expect(audit({ env })).toEqual(["unknown", "reconciled:submitted"]);
});

it("records paused observation but keeps creation unknown if readback identifies another operation", async () => {
  const env = await partialCreation();
  const readback = await provider({ env });
  value({ outcome: env.capabilities.setReadback({ context, readback: { ...readback, complete: true, operationId: "other-create" } }) });

  expect(await env.service.reconcile(env.operation)).toEqual(receipt({ env, status: "unknown" }));
  expect(await status({ env })).toBe("unknown");
  expect(value({ outcome: await env.repo.get({ context, campaignId: env.saved.campaignId }) })?.observation).toEqual(readback.state);
  expect(audit({ env })).toEqual(["unknown", "reconciled:unknown"]);
});

it.each(["finish", "audit"] as const)("returns reconciliation %s failure and persists evidence on retry", async failingPort => {
  const env = await partialCreation();
  const readback = await provider({ env });
  value({ outcome: env.capabilities.setReadback({ context, readback: { ...readback, complete: true } }) });
  let connected = false;
  const jobs: CampaignJobPort = { ...env.jobs, async finish(input, options) {
    if (!connected && failingPort === "finish" && input.operationId === env.operation.operationId) return unavailable;
    return env.jobs.finish(input, options);
  } };
  const auditPort: typeof env.audit = { ...env.audit, async record(input, options) {
    if (!connected && failingPort === "audit" && input.operationId === env.operation.operationId) return unavailable;
    return env.audit.record(input, options);
  } };
  const service = createCampaignService({ ...env, jobs, audit: auditPort });

  expect(await service.reconcile(env.operation)).toEqual(unavailable);
  expect(await status({ env })).toBe(failingPort === "finish" ? "unknown" : "submitted");
  connected = true;
  expect(await service.reconcile(env.operation)).toEqual(receipt({ env, status: "submitted" }));
  expect(audit({ env })).toEqual(["unknown", "reconciled:submitted"]);
});

it.each(["unavailable", "missing"] as const)("keeps creation unknown if its campaign readback record becomes %s", async fault => {
  const env = await queuedCreation();
  let created = false;
  const capabilities: typeof env.capabilities = { ...env.capabilities, async createPaused(input, options) {
    const result = await env.capabilities.createPaused(input, options);
    created = result.ok && input.campaignId === env.saved.campaignId;
    return result;
  } };
  const repo: typeof env.repo = { ...env.repo, async get(input, options) {
    if (!created || input.campaignId !== env.saved.campaignId) return env.repo.get(input, options);
    return fault === "unavailable" ? unavailable : { ok: true as const, value: null };
  } };
  const expected = fault === "unavailable" ? unavailable : {
    ok: false, error: { code: "forbidden", message: "Campaign unavailable in scope", retryable: false },
  };

  expect(await createCampaignService({ ...env, capabilities, repo }).dispatch(env.operation)).toEqual(expected);
  expect(await status({ env })).toBe("unknown");
  expect((await provider({ env })).state.state).toBe("paused");
});

it("returns a cancelled readback after the provider creates paused and recovers by reconciliation", async () => {
  const env = await queuedCreation();
  const controller = new AbortController();
  const capabilities: typeof env.capabilities = { ...env.capabilities, async createPaused(input, options) {
    const result = await env.capabilities.createPaused(input, options);
    if (result.ok) controller.abort(new DOMException("Creation readback deadline elapsed", "TimeoutError"));
    return result;
  } };
  const service = createCampaignService({ ...env, capabilities });

  expect(await service.dispatch(env.operation, { signal: controller.signal })).toEqual(cancelled);
  expect(await status({ env })).toBe("unknown");
  expect((await provider({ env })).state.state).toBe("paused");
  expect(await service.reconcile(env.operation)).toEqual(receipt({ env, status: "submitted" }));
  expect(audit({ env })).toEqual(["unknown", "reconciled:submitted"]);
});

it("keeps creation uncertain when its paused observation cannot be persisted", async () => {
  const env = await queuedCreation();
  const repo: typeof env.repo = { ...env.repo, async observe(input, options) {
    if (input.state.campaignId === env.saved.campaignId) return unavailable;
    return env.repo.observe(input, options);
  } };

  expect(await createCampaignService({ ...env, repo }).dispatch(env.operation)).toEqual(unavailable);
  expect(await status({ env })).toBe("unknown");
  expect(value({ outcome: await env.repo.get({ context, campaignId: env.saved.campaignId }) })?.observation).toBeNull();
  expect((await provider({ env })).state.state).toBe("paused");
});

it("keeps generated incomplete, mixed, duplicate or empty hierarchies unverified", async () => {
  const env = await partialCreation();
  const readback = await provider({ env });
  let seed = 0xa801;
  for (let sample = 0; sample < 12; sample += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const id = readback.state.campaignId;
    const hierarchy = Array.from({ length: (seed % 12) + 2 }, (_, index) => ({
      entityId: index === 0 ? id : id + "/generated-ad-" + index, state: "paused" as const,
    }));
    const cases: readonly CampaignReadback[] = [
      { ...readback, complete: false, hierarchy },
      { ...readback, complete: true, hierarchy: [...hierarchy, hierarchy[seed % hierarchy.length]] },
      { ...readback, complete: true, hierarchy: [...hierarchy, { entityId: id + "/active-child", state: "active" }] },
      { ...readback, complete: true, hierarchy: [] },
    ];

    await verifyUncertainHierarchies({ env, cases });
  }
});

async function verifyUncertainHierarchies(required: { env: Creation; cases: readonly CampaignReadback[] }) {
  const { env, cases } = required;
  for (const readback of cases) {
    value({ outcome: env.capabilities.setReadback({ context, readback }) });
    expect(await env.service.reconcile(env.operation)).toEqual(receipt({ env, status: "unknown" }));
    expect(value({ outcome: await env.repo.get({ context, campaignId: env.saved.campaignId }) })?.observation)
      .toEqual({ ...readback.state, state: "unknown" });
  }
}

it("claims the original operation when a dispatch caller changes its lookup key in flight", async () => {
  const env = await queuedLaunch();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const jobs: CampaignJobPort = { ...env.jobs, async get(input, options) {
    const result = await env.jobs.get(input, options);
    if (input.operationId !== env.operation.operationId) return result;
    entered.resolve();
    await resume.promise;
    return result;
  } };
  const input = { ...env.operation };

  const pending = createCampaignService({ ...env, jobs }).dispatch(input);
  await entered.promise;
  input.operationId = "other-launch";
  resume.resolve();

  expect(await pending).toEqual(receipt({ env, status: "submitted" }));
  expect((await provider({ env })).operationId).toBe("launch-1");
  expect(await env.jobs.get(input)).toEqual({ ok: true, value: null });
});
