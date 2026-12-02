import { expect, it } from "vitest";
import { createMemoryPolicyRepo, createPolicyService } from "../index.js";
import { context, grant, subject } from "./fixtures.js";

it("keeps service cancellation authoritative when a snapshot supplier cannot cancel", async () => {
  const memory = createMemoryPolicyRepo({ evidence: [grant] });
  const service = createPolicyService({
    repo: { ...memory, snapshot: input => memory.snapshot(input) },
    clock: { now: () => grant.recordedAt },
  });
  const input = { context, subjectId: subject.subjectId };
  const signal = AbortSignal.timeout(0);
  await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  expect(await service.snapshot(input, { signal })).toEqual({
    ok: false, error: { code: "cancelled", message: "Policy operation cancelled", retryable: false },
  });
  expect(await service.snapshot(input)).toEqual({
    ok: true, value: { consents: [grant.consent], suppressions: [], holdout: false },
  });
});

it("rejects fractional clock evidence and accepts the same record once the clock is valid", async () => {
  const repo = createMemoryPolicyRepo({});
  let now = grant.recordedAt + 0.5;
  const service = createPolicyService({ repo, clock: { now: () => now } });
  const input = { context, evidence: grant };
  expect(await service.appendEvidence(input)).toEqual({
    ok: false, error: { code: "invalid_input", message: "Evidence time is invalid or in the future", retryable: false },
  });
  expect(await service.snapshot({ context, subjectId: subject.subjectId }))
    .toEqual({ ok: true, value: { consents: [], suppressions: [], holdout: false } });
  now = grant.recordedAt;
  expect(await service.appendEvidence(input)).toEqual({ ok: true, value: grant });
});
