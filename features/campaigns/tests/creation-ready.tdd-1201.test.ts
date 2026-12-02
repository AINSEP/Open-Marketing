import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import type { CampaignJob, CampaignJobPort, CampaignRecord } from "../index.js";
import { pausedCreationReady } from "../src/creation-ready.js";
import { context, fixture, proposal, request, value } from "./fixtures.js";

const operationId = "create-1";
const key = { context, operationId };
const ready = { ok: true, value: undefined };
const unverified = {
  ok: false, error: { code: "conflict", message: "Creation operation has not been verified", retryable: false },
};

async function verifiedCreation() {
  const env = await fixture();
  const receipt = value({ outcome: await env.service.createPaused({ context, draft: env.draft }) });
  const record = value({ outcome: await env.repo.get({ context, campaignId: receipt.campaignId }) });
  if (!record) throw new Error("Fixture campaign failed to persist");
  return { ...env, record };
}

function outboxRead(required: { jobs: CampaignJobPort; change: (job: CampaignJob) => CampaignJob | null }): CampaignJobPort {
  return { ...required.jobs, async get(input, options) {
    const result = await required.jobs.get(input, options);
    if (!result.ok || !result.value || input.operationId !== operationId) return result;
    return { ok: true, value: required.change(result.value) };
  } };
}

function replacementLaunch(required: { job: CampaignJob; record: CampaignRecord }): CampaignJob {
  const card = proposal({ campaignId: required.record.receipt.campaignId, operationId });
  const approved = request({ proposal: card });
  return { ...required.job, argumentsDigest: approved.argumentsDigest, intent: { kind: "launch", request: approved, proposal: card } };
}

function alteredCreation(required: { job: CampaignJob; field: "campaign" | "draft" }): CampaignJob {
  const { job, field } = required;
  if (job.intent.kind !== "create") throw new Error("Fixture creation job expected");
  if (field === "campaign") return { ...job, intent: { ...job.intent, campaignId: "other-campaign" } };
  const draft = { ...job.intent.draft, name: "Different paused draft" };
  const argumentsDigest = createHash("sha256").update(JSON.stringify(draft)).digest("hex");
  return { ...job, argumentsDigest, intent: { ...job.intent, draft } };
}

it("rejects unverified observation even when the creation job is submitted", async () => {
  const env = await verifiedCreation();
  const record = { ...env.record, receipt: { ...env.record.receipt, observedState: "unknown" as const }, observation: null };

  expect(await pausedCreationReady({ jobs: env.jobs, context, record })).toEqual({
    ok: false, error: { code: "conflict", message: "Paused creation has not been verified", retryable: false },
  });
});

it("propagates an outbox outage and reevaluates readiness on retry", async () => {
  const env = await verifiedCreation();
  const unavailable = { ok: false, error: { code: "unavailable", message: "Creation outbox disconnected", retryable: true } } as const;
  let connected = false;
  const jobs: CampaignJobPort = { ...env.jobs, async get(input, options) {
    if (!connected && input.operationId === operationId) return unavailable;
    return env.jobs.get(input, options);
  } };

  expect(await pausedCreationReady({ jobs, context, record: env.record })).toEqual(unavailable);
  connected = true;
  expect(await pausedCreationReady({ jobs, context, record: env.record })).toEqual(ready);
});

it("propagates a caller timeout while waiting for the scoped creation row", async () => {
  const env = await verifiedCreation();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const controller = new AbortController();
  const jobs: CampaignJobPort = { ...env.jobs, async get(input, options) {
    entered.resolve();
    await resume.promise;
    return env.jobs.get(input, options);
  } };

  const result = pausedCreationReady({ jobs, context, record: env.record }, { signal: controller.signal });
  await entered.promise;
  controller.abort(new DOMException("Time budget elapsed", "TimeoutError"));
  resume.resolve();

  expect(await result).toEqual({
    ok: false, error: { code: "cancelled", message: "Campaign call cancelled", retryable: false },
  });
});

it("rejects paused evidence when the creation outbox has no row", async () => {
  const env = await verifiedCreation();
  const jobs = outboxRead({ jobs: env.jobs, change: () => null });

  expect(await pausedCreationReady({ jobs, context, record: env.record })).toEqual(unverified);
});

it.each(["queued", "dispatching", "unknown"] as const)("rejects a %s creation job even with paused evidence", async status => {
  const env = await verifiedCreation();
  const jobs = outboxRead({ jobs: env.jobs, change: job => ({ ...job, status }) });

  expect(await pausedCreationReady({ jobs, context, record: env.record })).toEqual(unverified);
});

it("rejects a submitted launch job substituted for creation", async () => {
  const env = await verifiedCreation();
  const jobs = outboxRead({ jobs: env.jobs, change: job => replacementLaunch({ job, record: env.record }) });

  expect(await pausedCreationReady({ jobs, context, record: env.record })).toEqual(unverified);
});

it.each(["campaign", "draft"] as const)("rejects a submitted creation bound to a different %s", async field => {
  const env = await verifiedCreation();
  const jobs = outboxRead({ jobs: env.jobs, change: job => alteredCreation({ job, field }) });

  expect(await pausedCreationReady({ jobs, context, record: env.record })).toEqual({
    ok: false, error: { code: "conflict", message: "Creation evidence identity mismatch", retryable: false },
  });
});

it("rechecks the submitted creation status instead of caching its earlier readiness", async () => {
  const env = await verifiedCreation();
  const input = { jobs: env.jobs, context, record: env.record };

  expect(await pausedCreationReady(input)).toEqual(ready);
  value({ outcome: await env.jobs.finish({ ...key, status: "unknown" }) });
  expect(await pausedCreationReady(input)).toEqual(unverified);
});

it("rejects creation evidence when the candidate draft changes while its job is read", async () => {
  const env = await verifiedCreation();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const jobs: CampaignJobPort = { ...env.jobs, async get(input, options) {
    const result = await env.jobs.get(input, options);
    entered.resolve();
    await resume.promise;
    return result;
  } };
  const record = { ...env.record, draft: { ...env.record.draft } };

  const pending = pausedCreationReady({ jobs, context, record });
  await entered.promise;
  record.draft.name = "Different paused draft submitted during lookup";
  resume.resolve();

  expect(await pending).toEqual({
    ok: false, error: { code: "conflict", message: "Creation evidence identity mismatch", retryable: false },
  });
});
