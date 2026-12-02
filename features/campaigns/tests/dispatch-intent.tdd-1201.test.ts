import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createCampaignService, createMemoryCampaignAsset } from "../index.js";
import type { CampaignJob, CampaignAssetPort } from "../index.js";
import { prepareCreation } from "../src/create.js";
import { checkIntent, intentCampaignId } from "../src/dispatch-intent.js";
import { context, fixture, flight, proposal, request, revisionDigest, value } from "./fixtures.js";

const ready = { ok: true, value: undefined } as const;
const expired = { ok: false, error: { code: "expired", message: "Flight ended before dispatch", retryable: false } } as const;
const unavailable = { ok: false, error: { code: "unavailable", message: "Campaign lookup interrupted", retryable: true } } as const;

async function pendingCreation() {
  const env = await fixture();
  const saved = value({ outcome: await prepareCreation({ dependencies: env, input: { context, draft: env.draft } }) });
  const job = value({ outcome: await env.jobs.get({ context, operationId: env.draft.operationId }) });
  if (!job || job.intent.kind !== "create") throw new Error("Fixture creation job was not queued");
  return { ...env, saved, job: { ...job, intent: job.intent } };
}

async function pendingLaunch() {
  const env = await fixture();
  const saved = value({ outcome: await env.service.createPaused({ context, draft: env.draft }) });
  const proposal = value({ outcome: await env.service.proposeLaunch({ context, campaignId: saved.campaignId, flight }) });
  const approved = request({ proposal });
  value({ outcome: env.safety.approve({ context, proposal, approvalId: approved.approvalId }) });
  value({ outcome: await env.service.launch({ context, request: approved }) });
  const job = value({ outcome: await env.jobs.get({ context, operationId: approved.operationId }) });
  if (!job || job.intent.kind !== "launch") throw new Error("Fixture launch job was not queued");
  return { ...env, saved, job: { ...job, intent: job.intent } };
}

it("selects the persisted campaign identity for both creation and launch jobs", async () => {
  const pending = await pendingCreation();
  const separateId = "repository-assigned-campaign";
  const creation: CampaignJob = { ...pending.job, intent: { ...pending.job.intent, campaignId: separateId } };
  const card = proposal({ campaignId: "approved-launch-campaign" });
  const approved = request({ proposal: card });
  const launch: CampaignJob = {
    ...pending.job, operationId: approved.operationId, argumentsDigest: approved.argumentsDigest,
    intent: { kind: "launch", request: approved, proposal: card },
  };

  expect(intentCampaignId({ job: creation })).toBe(separateId);
  expect(intentCampaignId({ job: launch })).toBe("approved-launch-campaign");
});

it("returns the exact repository lookup error and permits a fresh intent check after recovery", async () => {
  const env = await pendingCreation();
  let connected = false;
  const repo: typeof env.repo = { ...env.repo, async get(input, options) {
    if (!connected && input.campaignId === env.saved.campaignId) return unavailable;
    return env.repo.get(input, options);
  } };
  const input = { dependencies: { ...env, repo }, context, job: env.job };

  expect(await checkIntent(input)).toEqual(unavailable);
  connected = true;
  expect(await checkIntent(input)).toEqual(ready);
});

it("forbids a create intent whose campaign is missing from the requested scope", async () => {
  const env = await pendingCreation();
  const job: CampaignJob = { ...env.job, intent: { ...env.job.intent, campaignId: "missing-campaign" } };

  expect(await checkIntent({ dependencies: env, context, job })).toEqual({
    ok: false, error: { code: "forbidden", message: "Campaign unavailable in scope", retryable: false },
  });
});

it("rejects a validly hashed creation intent with changed immutable draft values", async () => {
  const env = await pendingCreation();
  const draft = { ...env.job.intent.draft, placements: ["feed"] };
  const argumentsDigest = createHash("sha256").update(JSON.stringify(draft)).digest("hex");
  const job: CampaignJob = { ...env.job, argumentsDigest, intent: { ...env.job.intent, draft } };

  expect(await checkIntent({ dependencies: env, context, job })).toEqual({
    ok: false, error: { code: "conflict", message: "Queued creation draft changed", retryable: false },
  });
});

it("propagates proposal account mismatch before considering a launch ready", async () => {
  const env = await pendingLaunch();
  const repo: typeof env.repo = { ...env.repo, async get(input, options) {
    const result = await env.repo.get(input, options);
    if (!result.ok || !result.value || input.campaignId !== env.saved.campaignId) return result;
    return { ok: true as const, value: { ...result.value, draft: { ...result.value.draft, accountId: "changed-account" } } };
  } };

  expect(await checkIntent({ dependencies: { ...env, repo }, context, job: env.job })).toEqual({
    ok: false, error: { code: "forbidden", message: "Proposal account mismatch", retryable: false },
  });
});

it("rejects a launch when its stored campaign is no longer observed paused", async () => {
  const env = await pendingLaunch();
  value({ outcome: await env.repo.observe({ context, state: {
    campaignId: env.saved.campaignId, state: "active", observedAt: 901, providerReference: "independent-activation",
  } }) });

  expect(await checkIntent({ dependencies: env, context, job: env.job })).toEqual({
    ok: false, error: { code: "conflict", message: "Launch requires current paused evidence", retryable: false },
  });
});

it("accepts a launch one tick before its flight ends and rejects it at the deadline", async () => {
  const env = await pendingLaunch();
  const input = { dependencies: env, context, job: env.job };

  env.setTime({ now: flight.window.end - 1 });
  expect(await checkIntent(input)).toEqual(ready);
  env.setTime({ now: flight.window.end });
  expect(await checkIntent(input)).toEqual(expired);
});

it("refuses paused launch evidence until the matching creation outbox row is verified", async () => {
  const env = await pendingLaunch();
  value({ outcome: await env.jobs.finish({ context, operationId: env.draft.operationId, status: "unknown" }) });

  expect(await checkIntent({ dependencies: env, context, job: env.job })).toEqual({
    ok: false, error: { code: "conflict", message: "Creation operation has not been verified", retryable: false },
  });
});

it("rechecks creative digests for a second creation check and accepts restored revisions", async () => {
  const env = await pendingCreation();
  const input = { dependencies: env, context, job: env.job };

  expect(await checkIntent(input)).toEqual(ready);
  value({ outcome: env.assets.put({ context, creativeId: "creative-1", revisionDigest: "b".repeat(64) }) });
  expect(await checkIntent(input)).toEqual({
    ok: false, error: { code: "conflict", message: "Creative revisions changed", retryable: false },
  });
  value({ outcome: env.assets.put({ context, creativeId: "creative-1", revisionDigest }) });
  expect(await checkIntent(input)).toEqual(ready);
});

it("propagates cancellation when its creative read reaches the caller deadline", async () => {
  const env = await pendingCreation();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const controller = new AbortController();
  const assets: CampaignAssetPort = { async resolve(input, options) {
    entered.resolve();
    await resume.promise;
    return env.assets.resolve(input, options);
  } };

  const pending = checkIntent({ dependencies: { ...env, assets }, context, job: env.job }, { signal: controller.signal });
  await entered.promise;
  controller.abort(new DOMException("Creative lookup timed out", "TimeoutError"));
  resume.resolve();

  expect(await pending).toEqual({
    ok: false, error: { code: "cancelled", message: "Campaign call cancelled", retryable: false },
  });
});

it("blocks activation when the flight expires during the final creative read", async () => {
  // Regression: the flight deadline is rechecked after the awaited final creative read, so an expired flight cannot activate.
  const env = await pendingLaunch();
  const operation = { context, operationId: env.job.operationId };
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const assets: CampaignAssetPort = { async resolve(input, options) {
    const row = value({ outcome: await env.jobs.get(operation) });
    if (row?.status !== "dispatching") return env.assets.resolve(input, options);
    entered.resolve();
    await resume.promise;
    return env.assets.resolve(input, options);
  } };
  const service = createCampaignService({ ...env, assets });

  env.setTime({ now: flight.window.end - 1 });
  const dispatch = service.dispatch(operation);
  await entered.promise;
  env.setTime({ now: flight.window.end });
  resume.resolve();

  const dispatched = await dispatch;
  const observed = value({ outcome: await env.capabilities.readState({
    ...operation, campaignId: env.saved.campaignId, connectionId: env.draft.connectionId, accountId: env.draft.accountId,
  }) });
  expect({ dispatched, providerState: observed.state.state })
    .toEqual({ dispatched: expired, providerState: "paused" });
});

it("returns the scoped asset failure when the creation creative has disappeared", async () => {
  const env = await pendingCreation();
  const assets = createMemoryCampaignAsset({});

  expect(await checkIntent({ dependencies: { ...env, assets }, context, job: env.job })).toEqual({
    ok: false, error: { code: "forbidden", message: "Creative unavailable in scope", retryable: false },
  });
});
