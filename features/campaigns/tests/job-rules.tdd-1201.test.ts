import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createMemoryCampaignJob } from "../index.js";
import type { CampaignJob, CampaignJobPort } from "../index.js";
import { boundJob, intentIdentity, readJob } from "../src/job-rules.js";
import { context, draft, otherContext, proposal, request, value } from "./fixtures.js";

const key = { context, operationId: draft.operationId };
const invalid = { ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false } } as const;
const conflict = { ok: false, error: { code: "conflict", message: "Job operation identity mismatch", retryable: false } } as const;
const forbidden = { ok: false, error: { code: "forbidden", message: "Job scope mismatch", retryable: false } } as const;

function creationJob(required: { operationId?: string; name?: string } = {}): CampaignJob {
  const saved = { ...draft, operationId: required.operationId ?? draft.operationId, name: required.name ?? draft.name };
  return {
    jobId: "persisted-job", scope: context.scope, operationId: saved.operationId,
    argumentsDigest: createHash("sha256").update(JSON.stringify(saved)).digest("hex"),
    intent: { kind: "create", campaignId: "campaign-paused", draft: saved }, status: "queued",
  };
}

function launchJob(): CampaignJob {
  const card = proposal({ campaignId: "campaign-paused" });
  const approved = request({ proposal: card });
  return {
    jobId: "persisted-launch", scope: context.scope, operationId: approved.operationId,
    argumentsDigest: approved.argumentsDigest, intent: { kind: "launch", request: approved, proposal: card }, status: "queued",
  };
}

async function store(required: { job: CampaignJob; transform?: (row: CampaignJob) => CampaignJob }): Promise<CampaignJobPort> {
  const jobs = createMemoryCampaignJob({});
  const { job, transform } = required;
  value({ outcome: await jobs.enqueue({ context, operationId: job.operationId, argumentsDigest: job.argumentsDigest, intent: job.intent }) });
  return { ...jobs, async get(input, options) {
    const result = await jobs.get(input, options);
    if (!result.ok || !result.value || !transform) return result;
    return { ok: true, value: transform(result.value) };
  } };
}

it("requires the exact creation operation key and digest across generated drafts", () => {
  let seed = 0x4d79;
  for (let iteration = 0; iteration < 24; iteration += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const row = creationJob({ operationId: "creation-" + seed, name: "Paused draft " + iteration });
    expect(intentIdentity(row)).toBe(true);
    expect(intentIdentity({ ...row, operationId: "other-" + seed })).toBe(false);
    expect(intentIdentity({ ...row, argumentsDigest: "e".repeat(64) })).toBe(false);
  }
});

it("requires the exact request, digest and spend envelope on a launch job", () => {
  const row = launchJob();
  if (row.intent.kind !== "launch") throw new Error("Fixture launch job expected");
  const card = row.intent.proposal;
  const operation = { ...card.operations[0], moneyExposure: null };

  expect(intentIdentity(row)).toBe(true);
  expect(intentIdentity({ ...row, operationId: "another-operation" })).toBe(false);
  expect(intentIdentity({ ...row, argumentsDigest: "a".repeat(64) })).toBe(false);
  expect(intentIdentity({ ...row, intent: { ...row.intent, proposal: { ...card, operations: [operation] } } })).toBe(false);
});

it("preserves an absent outbox row as a scoped null result", async () => {
  const jobs = await store({ job: creationJob() });

  expect(boundJob({ ...key, value: null })).toEqual({ ok: true, value: null });
  expect(await readJob({ jobs, ...key, context: otherContext })).toEqual({ ok: true, value: null });
});

it("returns invalid_input for an unrecognized persisted status", async () => {
  const job = creationJob();
  const malformed = { ...job, status: "retrying" };
  const jobs = await store({ job, transform: row => ({ ...row, status: "retrying" }) as unknown as CampaignJob });

  expect(boundJob({ ...key, value: malformed })).toEqual(invalid);
  expect(await readJob({ ...key, jobs })).toEqual(invalid);
});

it("rejects a stored row from another workspace even when its key and intent match", async () => {
  const job = creationJob();
  const jobs = await store({ job, transform: row => ({ ...row, scope: otherContext.scope }) });

  expect(boundJob({ ...key, value: { ...job, scope: otherContext.scope } })).toEqual(forbidden);
  expect(await readJob({ ...key, jobs })).toEqual(forbidden);
});

it("rejects a valid row bound to another operation", () => {
  expect(boundJob({ ...key, value: creationJob({ operationId: "create-2" }) })).toEqual(conflict);
});

it("rejects a valid key with a digest from a different draft", () => {
  const job = creationJob();
  const changed = creationJob({ name: "Changed immutable draft" });

  expect(boundJob({ ...key, value: { ...job, intent: changed.intent } })).toEqual(conflict);
});

it("returns the complete persisted launch job across a JSON round-trip and repeat read", async () => {
  const job = launchJob();
  const jobs = await store({ job });
  const { jobId } = value({ outcome: await jobs.enqueue({
    context, operationId: job.operationId, argumentsDigest: job.argumentsDigest, intent: job.intent,
  }) });
  const input = { context, operationId: job.operationId };
  const expected = { ok: true, value: { ...job, jobId } };

  expect(boundJob({ ...input, value: JSON.parse(JSON.stringify(expected.value)) })).toEqual(expected);
  expect(await readJob({ ...input, jobs })).toEqual(expected);
  expect(await readJob({ ...input, jobs })).toEqual(expected);
});

it("returns the outbox timeout and reads the persisted row on a fresh call", async () => {
  const job = creationJob();
  const jobs = await store({ job });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const controller = new AbortController();
  const delayed: CampaignJobPort = { ...jobs, async get(input, options) {
    entered.resolve();
    await resume.promise;
    return jobs.get(input, options);
  } };

  const pending = readJob({ ...key, jobs: delayed }, { signal: controller.signal });
  await entered.promise;
  controller.abort(new DOMException("Outbox read timed out", "TimeoutError"));
  resume.resolve();

  expect(await pending).toEqual({
    ok: false, error: { code: "cancelled", message: "Campaign call cancelled", retryable: false },
  });
  const { jobId } = value({ outcome: await jobs.enqueue({ ...key, argumentsDigest: job.argumentsDigest, intent: job.intent }) });
  expect(await readJob({ ...key, jobs: delayed })).toEqual({ ok: true, value: { ...job, jobId } });
});

it("refuses to release a job if the requested workspace changes during its read", async () => {
  const jobs = await store({ job: creationJob() });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const delayed: CampaignJobPort = { ...jobs, async get(input, options) {
    const result = await jobs.get(input, options);
    entered.resolve();
    await resume.promise;
    return result;
  } };
  const scoped = structuredClone(context);
  const pending = readJob({ ...key, context: scoped, jobs: delayed });

  await entered.promise;
  scoped.scope.workspaceId = otherContext.scope.workspaceId;
  resume.resolve();

  expect(await pending).toEqual(forbidden);
  expect(await readJob({ ...key, context: scoped, jobs })).toEqual({ ok: true, value: null });
});
