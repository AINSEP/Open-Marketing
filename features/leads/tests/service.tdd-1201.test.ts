import { expect, it } from "vitest";
import { createLeadsService, createMemoryLeadsRepo } from "../index.js";
import type { LeadsRepoPort } from "../index.js";
import { attribution, context, runtime, value } from "./fixtures.js";

const intake = { context, subjectId: "subject", source: { kind: "form" as const, ref: "submission" }, occurredAt: 200, attribution };
const history = { context, leadId: "generated-1", page: { limit: 20 } };
const change = { context, leadId: history.leadId, to: "qualified" as const, expectedRevision: 1, changeId: "qualify" };
const timedOut = { ok: false, error: { code: "unavailable", message: "Lead storage timed out", retryable: true } } as const;

function stageEvidence(required: { revision: number; from: "new" | "qualified"; to: "qualified" | "spam"; eventId: string; retractsEventId: string | null; at: number }) {
  return {
    ...required, scope: context.scope, leadId: history.leadId, actor: context.principal,
    correlationId: context.correlationId, traceId: context.traceId, runId: context.runId,
  };
}

it("links a spam retraction to the immediately preceding stage event", async () => {
  const repo = createMemoryLeadsRepo({});
  const fixture = runtime();
  const service = createLeadsService({ ...fixture, repo });
  value(await service.capture(intake));
  const qualified = value(await service.setStage(change));
  fixture.time.now = 8000;
  const spam = { ...change, to: "spam" as const, expectedRevision: 2, changeId: "flag-spam" };
  const expected = { ok: true, value: { ...qualified, stage: "spam", revision: 3, lastEventId: "flag-spam" } };
  expect(await service.setStage(spam)).toEqual(expected);
  expect(await service.setStage(spam)).toEqual(expected);
  const events = value(await service.history(history)).items;
  expect(events.slice(1)).toEqual([
    stageEvidence({ revision: 2, from: "new", to: "qualified", eventId: "qualify", retractsEventId: null, at: 1000 }),
    stageEvidence({ revision: 3, from: "qualified", to: "spam", eventId: "flag-spam", retractsEventId: "qualify", at: 8000 }),
  ]);
});

it("preserves the repository timeout and lets the same stage change retry", async () => {
  const memory = createMemoryLeadsRepo({});
  let timedOutRead = true;
  const repo: LeadsRepoPort = { ...memory, async get(input, options) {
    return timedOutRead && input.leadId === change.leadId ? timedOut : memory.get(input, options);
  } };
  const service = createLeadsService({ ...runtime(), repo });
  const original = value(await service.capture(intake));
  expect(await service.setStage(change)).toEqual(timedOut);
  expect(await memory.get({ context, leadId: original.leadId })).toEqual({ ok: true, value: original });
  timedOutRead = false;
  expect(await service.setStage(change)).toEqual({
    ok: true, value: { ...original, stage: "qualified", revision: 2, lastEventId: "qualify" },
  });
});

it("uses the parsed stage while the repository read is in flight", async () => {
  const memory = createMemoryLeadsRepo({});
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const repo: LeadsRepoPort = { ...memory, async get(input, options) {
    entered.resolve();
    await resume.promise;
    return memory.get(input, options);
  } };
  const service = createLeadsService({ ...runtime(), repo });
  const original = value(await service.capture(intake));
  const requested: Parameters<typeof service.setStage>[0] = { ...change };
  const pending = service.setStage(requested);
  await entered.promise;
  requested.to = "won";
  resume.resolve();
  expect(await pending).toEqual({ ok: true, value: { ...original, stage: "qualified", revision: 2, lastEventId: "qualify" } });
  expect(value(await service.history(history)).items.at(-1))
    .toEqual(stageEvidence({ revision: 2, from: "new", to: "qualified", eventId: "qualify", retractsEventId: null, at: 1000 }));
});

// Regression: a thrown stage-read dependency stays inside the typed lead service boundary as a redacted unavailable outcome.
it("returns a redacted unavailable outcome when a stage read throws", async () => {
  const memory = createMemoryLeadsRepo({});
  const repo: LeadsRepoPort = { ...memory, async get(input, options) {
    if (input.leadId === change.leadId) throw new Error("private database connection details");
    return memory.get(input, options);
  } };
  const service = createLeadsService({ ...runtime(), repo });
  const original = value(await service.capture(intake));
  const observed = await service.setStage(change).catch(error => ({ rejected: String(error) }));
  expect(await memory.get({ context, leadId: original.leadId })).toEqual({ ok: true, value: original });
  expect(observed).toEqual({ ok: false, error: { code: "unavailable", message: "Leads operation unavailable", retryable: false } });
});

it("preserves lead and stage evidence when erasure is cancelled and anonymizes on retry", async () => {
  const repo = createMemoryLeadsRepo({});
  const service = createLeadsService({ ...runtime(), repo });
  const original = value(await service.capture(intake));
  const evidence = await service.history(history);
  const input = { context, subjectId: intake.subjectId };
  expect(await service.purgeSubject(input, { signal: AbortSignal.abort() })).toEqual({
    ok: false, error: { code: "cancelled", message: "Leads operation cancelled", retryable: false },
  });
  expect(await service.get({ context, leadId: original.leadId })).toEqual({ ok: true, value: original });
  expect(await service.purgeSubject(input)).toEqual({ ok: true, value: undefined });
  expect(await service.get({ context, leadId: original.leadId })).toEqual({ ok: true, value: { ...original, subjectId: null, erased: true } });
  expect(await service.history(history)).toEqual(evidence);
});
