import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createCampaignService } from "../index.js";
import { context, fixture, flight, revisionDigest, value } from "./fixtures.js";

const unavailable = { ok: false, error: { code: "unavailable", message: "Store connection reset", retryable: true } } as const;
const invalid = { ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false } } as const;
const campaignId = "campaign-" + createHash("sha256").update(JSON.stringify("create-1")).digest("hex").slice(0, 40);
const operation = { context, operationId: "create-1" };
const providerKey = { ...operation, campaignId, connectionId: "connection", accountId: "account" };
const paused = { campaignId, desiredState: "paused", observedState: "paused" } as const;
const unknown = { ...paused, observedState: "unknown" } as const;

it("rejects a non-paused draft before creating local or provider state", async () => {
  const env = await fixture();
  const draft = { ...env.draft, desiredState: "active" };

  expect(await env.service.createPaused({ context, draft })).toEqual(invalid);
  expect(await env.repo.get({ context, campaignId })).toEqual({ ok: true, value: null });
  expect(await env.jobs.get(operation)).toEqual({ ok: true, value: null });
  expect(await env.capabilities.readState(providerKey)).toEqual({
    ok: false, error: { code: "forbidden", message: "Provider account/campaign mismatch", retryable: false },
  });
});

it("retries a saved paused draft after a recoverable enqueue failure", async () => {
  const env = await fixture();
  let connected = false;
  const service = createCampaignService({ ...env, jobs: { ...env.jobs, async enqueue(input, options) {
    if (input.operationId === operation.operationId && !connected) return unavailable;
    return env.jobs.enqueue(input, options);
  } } });

  expect(await service.createPaused({ context, draft: env.draft })).toEqual(unavailable);
  expect(value({ outcome: await env.repo.get({ context, campaignId }) })?.receipt).toEqual(unknown);
  expect(await env.jobs.get(operation)).toEqual({ ok: true, value: null });

  connected = true;
  expect(await service.createPaused({ context, draft: env.draft })).toEqual({ ok: true, value: paused });
  expect(value({ outcome: await env.jobs.get(operation) })?.status).toBe("submitted");
});

it("returns the provider acknowledgement error and leaves the already-created campaign uncertain", async () => {
  const env = await fixture();
  const service = createCampaignService({ ...env, capabilities: { ...env.capabilities, async createPaused(input, options) {
    const result = await env.capabilities.createPaused(input, options);
    return result.ok && input.campaignId === campaignId ? unavailable : result;
  } } });

  expect(await service.createPaused({ context, draft: env.draft })).toEqual(unavailable);
  expect(value({ outcome: await env.capabilities.readState(providerKey) }).state.state).toBe("paused");
  expect(value({ outcome: await env.jobs.get(operation) })?.status).toBe("unknown");
  expect(value({ outcome: await env.repo.get({ context, campaignId }) })?.receipt).toEqual(unknown);
});

it("returns a final receipt read failure and recovers the durable result on retry", async () => {
  const env = await fixture();
  let unavailableOnce = true;
  const service = createCampaignService({ ...env, repo: { ...env.repo, async get(input, options) {
    const result = await env.repo.get(input, options);
    if (result.ok && result.value?.receipt.observedState === "paused" && unavailableOnce) {
      unavailableOnce = false;
      return unavailable;
    }
    return result;
  } } });

  expect(await service.createPaused({ context, draft: env.draft })).toEqual(unavailable);
  expect(value({ outcome: await env.jobs.get(operation) })?.status).toBe("submitted");
  expect(await service.createPaused({ context, draft: env.draft })).toEqual({ ok: true, value: paused });
  expect(env.audit.entries({}).map(entry => [entry.operationId, entry.outcome])).toEqual([["create-1", "submitted"]]);
});

it("returns unavailable when the saved campaign disappears from the final read", async () => {
  const env = await fixture();
  const service = createCampaignService({ ...env, repo: { ...env.repo, async get(input, options) {
    const result = await env.repo.get(input, options);
    return result.ok && result.value?.receipt.observedState === "paused" ? { ok: true, value: null } : result;
  } } });

  expect(await service.createPaused({ context, draft: env.draft })).toEqual({
    ok: false, error: { code: "unavailable", message: "Saved campaign disappeared", retryable: false },
  });
  expect(value({ outcome: await env.jobs.get(operation) })?.status).toBe("submitted");
});

it("returns the same verified paused receipt for a repeated creation intent", async () => {
  const env = await fixture();
  const input = { context, draft: env.draft };

  expect(await env.service.createPaused(input)).toEqual({ ok: true, value: paused });
  expect(await env.service.createPaused(input)).toEqual({ ok: true, value: paused });
  expect(value({ outcome: await env.capabilities.readState(providerKey) }).hierarchy).toEqual([
    { entityId: campaignId, state: "paused" },
    { entityId: campaignId + "/ad-set", state: "paused" },
    { entityId: campaignId + "/ad/creative-1", state: "paused" },
  ]);
  expect(env.audit.entries({}).map(entry => [entry.operationId, entry.outcome])).toEqual([["create-1", "submitted"]]);
});

it("keeps a partial provider creation unknown and ineligible for a launch proposal on replay", async () => {
  const env = await fixture({ creation: "partial" });
  const input = { context, draft: env.draft };

  expect(await env.service.createPaused(input)).toEqual({ ok: true, value: unknown });
  expect(await env.service.createPaused(input)).toEqual({ ok: true, value: unknown });
  expect(await env.service.proposeLaunch({ context, campaignId, flight })).toEqual({
    ok: false, error: { code: "conflict", message: "Paused creation has not been verified", retryable: false },
  });
  expect(value({ outcome: await env.jobs.get(operation) })?.status).toBe("unknown");
});

it("dispatches the original operation, creative list and scope when the caller edits them during preparation", async () => {
  const env = await fixture();
  value({ outcome: env.assets.put({ context, creativeId: "creative-2", revisionDigest }) });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const service = createCampaignService({ ...env, safety: { ...env.safety, async authorizeCreation(input, options) {
    const result = await env.safety.authorizeCreation(input, options);
    entered.resolve();
    await resume.promise;
    return result;
  } } });
  const input = { context: structuredClone(context), draft: { ...env.draft, creativeIds: [...env.draft.creativeIds] } };

  const creation = service.createPaused(input);
  await entered.promise;
  input.draft.operationId = "replacement";
  input.draft.creativeIds[0] = "creative-2";
  input.context.scope.workspaceId = "other";
  resume.resolve();

  expect(await creation).toEqual({ ok: true, value: paused });
  expect(value({ outcome: await env.repo.get({ context, campaignId }) })?.draft).toEqual(env.draft);
  expect(await env.jobs.get({ ...operation, operationId: "replacement" })).toEqual({ ok: true, value: null });
});

it("preserves unknown creation after a caller timeout and recovers with a fresh read", async () => {
  const env = await fixture();
  const controller = new AbortController();
  const capabilities: typeof env.capabilities = { ...env.capabilities, async createPaused(input, options) {
    const result = await env.capabilities.createPaused(input, options);
    if (result.ok) controller.abort(new DOMException("Creation deadline elapsed", "TimeoutError"));
    return result;
  } };
  const service = createCampaignService({ ...env, capabilities });
  const input = { context, draft: env.draft };

  expect(await service.createPaused(input, { signal: controller.signal })).toEqual({
    ok: false, error: { code: "cancelled", message: "Campaign call cancelled", retryable: false },
  });
  expect(value({ outcome: await env.jobs.get(operation) })?.status).toBe("unknown");
  expect(value({ outcome: await env.capabilities.readState(providerKey) }).state.state).toBe("paused");
  expect(await service.createPaused(input)).toEqual({ ok: true, value: unknown });
  expect(await service.reconcile(operation)).toEqual({ ok: true, value: { operationId: "create-1", status: "submitted" } });
  expect(value({ outcome: await env.repo.get({ context, campaignId }) })?.receipt).toEqual(paused);
});
