import { expect, it } from "vitest";
import { createPrivacyService } from "../index.js";
import type { PrivacyProcessingBlockPort, PrivacyRepoPort } from "../index.js";
import { context, digest, memoryParticipant, serviceFixture, unavailable, valueOf } from "./fixtures.js";

const subjectId = "subject";

it("marks decreasing removal progress failed without losing the previous count or tombstone", async () => {
  const member = memoryParticipant({ id: "contacts", suppression: [digest] });
  let reported = 5;
  const fixture = serviceFixture({ members: [{ ...member, participant: { ...member.participant, async run(input, options) {
    if (input.phase !== "externalRemoval") return member.participant.run(input, options);
    return { ok: true, value: { complete: false, removedCount: reported } };
  } } }] });
  const opened = valueOf({ outcome: await fixture.service.requestErasure({ context, subjectId }) });
  const input = { context, requestId: opened.requestId };
  valueOf({ outcome: await fixture.service.advance(input) });
  const pending = valueOf({ outcome: await fixture.service.advance(input) });
  expect(pending.participants.at(-1)).toEqual({ participantId: "contacts", phase: "externalRemoval", status: "pending", removedCount: 5 });
  reported = 4;
  const expected = { ...pending, status: "failed", participants: [...pending.participants.slice(0, -1), { participantId: "contacts", phase: "externalRemoval", status: "failed", removedCount: 5 }] };
  expect(await fixture.service.advance(input)).toEqual({ ok: true, value: expected });
  expect(await fixture.service.status(input)).toEqual({ ok: true, value: expected });
});

it("requires a valid processing-block acknowledgement before persisting erasure", async () => {
  const fixture = serviceFixture();
  let malformed = true;
  const block: PrivacyProcessingBlockPort = { async block(input, options) {
    const real = await fixture.block.block(input, options);
    return malformed && real.ok ? { ok: true, value: "unverified" as unknown as void } : real;
  } };
  const service = createPrivacyService({ ...fixture, block });
  expect(await service.requestErasure({ context, subjectId })).toEqual({
    ok: false, error: { code: "unavailable", message: "Invalid processing block result", retryable: true },
  });
  expect(await fixture.repo.get({ context, requestId: "request-1" })).toEqual({ ok: true, value: null });
  expect(fixture.blocked).toEqual(new Set([JSON.stringify([context.scope, subjectId])]));
  malformed = false;
  expect(await service.requestErasure({ context, subjectId })).toEqual({
    ok: true, value: { scope: context.scope, subjectId, requestId: "request-2", requestedAt: 123, status: "pending", phase: "plan",
      participants: [{ participantId: "contacts", phase: "plan", status: "pending", removedCount: 0 }], retainedSuppression: [] },
  });
});

it("rejects a different persisted erasure request returned for a status lookup", async () => {
  const fixture = serviceFixture();
  const requested = valueOf({ outcome: await fixture.service.requestErasure({ context, subjectId }) });
  const other = valueOf({ outcome: await fixture.service.requestErasure({ context, subjectId: "different" }) });
  let misrouted = true;
  const repo: PrivacyRepoPort = { ...fixture.repo, get(input, options) {
    return fixture.repo.get(misrouted ? { ...input, requestId: other.requestId } : input, options);
  } };
  const service = createPrivacyService({ ...fixture, repo });
  const input = { context, requestId: requested.requestId };
  expect(await service.status(input)).toEqual({
    ok: false, error: { code: "unavailable", message: "Erasure request ID mismatch", retryable: true },
  });
  misrouted = false;
  expect(await service.status(input)).toEqual({ ok: true, value: requested });
});

it("rechecks processing on a completed erasure and preserves its persisted checkpoint", async () => {
  const fixture = serviceFixture();
  const request = valueOf({ outcome: await fixture.service.requestErasure({ context, subjectId }) });
  const input = { context, requestId: request.requestId };
  for (const phase of ["plan", "externalRemoval", "purgeLocal", "attest"]) {
    expect(valueOf({ outcome: await fixture.service.status(input) }).phase).toBe(phase);
    valueOf({ outcome: await fixture.service.advance(input) });
  }
  const completed = valueOf({ outcome: await fixture.service.status(input) });
  expect(completed.status).toBe("complete");
  fixture.controls.failBlock = true;
  expect(await fixture.service.advance(input)).toEqual(unavailable);
  expect(await fixture.service.status(input)).toEqual({ ok: true, value: completed });
  fixture.controls.failBlock = false;
  expect(await fixture.service.advance(input)).toEqual({ ok: true, value: completed });
});

it("preserves a timeout on the guarded erasure reload and releases the gate for retry", async () => {
  const fixture = serviceFixture();
  const opened = valueOf({ outcome: await fixture.service.requestErasure({ context, subjectId }) });
  const readTimedOut = { ok: false, error: { code: "unavailable", message: "Guarded erasure read timed out", retryable: true } } as const;
  let reads = 0;
  const repo: PrivacyRepoPort = { ...fixture.repo, get(input, options) {
    return input.requestId === opened.requestId && ++reads === 2
      ? Promise.resolve(readTimedOut)
      : fixture.repo.get(input, options);
  } };
  const service = createPrivacyService({ ...fixture, repo });
  const input = { context, requestId: opened.requestId };
  expect(await service.advance(input)).toEqual(readTimedOut);
  expect(await service.status(input)).toEqual({ ok: true, value: opened });
  expect(await service.advance(input)).toEqual({ ok: true, value: {
    ...opened, phase: "externalRemoval", retainedSuppression: [digest], participants: [
      { participantId: "contacts", phase: "plan", status: "complete", removedCount: 0 },
      { participantId: "contacts", phase: "externalRemoval", status: "pending", removedCount: 0 },
    ],
  } });
});
