import { expect, it } from "vitest";
import type { CallContext } from "@open-marketing/contracts";
import { createMemoryWebEventRepo, createWebEventService } from "../index.js";
import type { ObservedCampaignPort, VisitTokenPort, WebEventRepoPort } from "../index.js";
import { clockFixture, context, destinationUrl, event, idsFixture, observedFixture, touch, visit } from "./fixtures.js";

const unavailable = { ok: false, error: { code: "unavailable", message: "Web-events operation unavailable", retryable: true } } as const;
const subjectId = "known-subject";
const read = { context, subjectId, window: { start: 0, end: 1000 }, limit: 10 };
const serviceContext: CallContext = { ...context, principal: { kind: "service", serviceId: "first-party-ingress" } };
const observed = observedFixture();
const tokens: VisitTokenPort = { async verify(input) {
  if (input.visitToken !== "signed-fixture" || input.context.scope.workspaceId !== visit.scope.workspaceId ||
      input.context.scope.ownerId !== visit.scope.ownerId) {
    return { ok: false, error: { code: "unauthenticated", message: "Unknown visit", retryable: false } };
  }
  return { ok: true, value: visit };
} };

function setup(required: { repo: WebEventRepoPort; observedCampaigns?: ObservedCampaignPort; tokens?: VisitTokenPort; clock: ReturnType<typeof clockFixture>["clock"] }) {
  return createWebEventService({
    repo: required.repo, tokens: required.tokens ?? tokens, observedCampaigns: required.observedCampaigns ?? observed,
    clock: required.clock, ids: idsFixture(), collectionAuthority: { async assess(input) {
      return { ok: true, value: { allowed: input.context.scope.workspaceId === context.scope.workspaceId &&
        input.context.scope.ownerId === context.scope.ownerId && input.event.source === "first-party" } };
    } },
  });
}

it("binds the original subject when the caller changes it during token verification", async () => {
  const clock = clockFixture();
  const repo = createMemoryWebEventRepo(clock);
  await repo.saveVisit({ context, visit });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const service = setup({ ...clock, repo, tokens: { async verify(input, options) {
    entered.resolve();
    await resume.promise;
    return tokens.verify(input, options);
  } } });
  const input = { context, subjectId, visitToken: "signed-fixture" };
  const pending = service.bindVisitor(input);
  await entered.promise;
  input.subjectId = "different";
  resume.resolve();
  const bound = { ok: true, value: { ...visit, subjectId } };
  expect(await pending).toEqual(bound);
  expect(await repo.saveVisit({ context, visit })).toEqual(bound);
});

it("acknowledges a committed service landing without campaign credit during an observation outage", async () => {
  const clock = clockFixture();
  const repo = createMemoryWebEventRepo(clock);
  const landing = event({ subjectId });
  const saved = touch({ event: landing, touchId: "generated-1" });
  let offline = true;
  const service = setup({ ...clock, repo, observedCampaigns: { observed(input, options) {
    return offline ? Promise.resolve(unavailable) : observed.observed(input, options);
  } } });
  const input = { context: serviceContext, event: landing };
  expect(await service.recordTouch(input)).toEqual({ ok: true, value: { ...saved, campaignId: null } });
  expect(await repo.touchesFor(read)).toEqual({ ok: true, value: [saved] });
  offline = false;
  expect(await service.recordTouch(input)).toEqual({ ok: true, value: saved });
});

it("rejects an acknowledgement for a different landing and preserves the original replay", async () => {
  const clock = clockFixture();
  const memory = createMemoryWebEventRepo(clock);
  let misreported = true;
  const repo: WebEventRepoPort = { ...memory, async recordTouch(input, options) {
    const result = await memory.recordTouch(input, options);
    return misreported && result.ok ? { ok: true, value: { ...result.value, eventId: "different-event" } } : result;
  } };
  const service = setup({ ...clock, repo });
  const landing = event({ subjectId });
  const input = { context, event: landing };
  expect(await service.recordTouch(input)).toEqual(unavailable);
  misreported = false;
  expect(await service.recordTouch(input)).toEqual({ ok: true, value: touch({ event: landing, touchId: "generated-1" }) });
});

it("refuses to return a touch page exceeding the requested bound", async () => {
  const clock = clockFixture();
  const memory = createMemoryWebEventRepo(clock);
  const repo: WebEventRepoPort = { ...memory, touchesFor(input, options) {
    return memory.touchesFor({ ...input, limit: input.limit + 1 }, options);
  } };
  const service = setup({ ...clock, repo });
  const earlier = event({ eventId: "first", occurredAt: 100, subjectId });
  const later = event({ eventId: "second", occurredAt: 101, subjectId });
  expect(await service.recordTouch({ context, event: earlier })).toEqual({ ok: true, value: touch({ event: earlier, touchId: "generated-1" }) });
  expect(await service.recordTouch({ context, event: later })).toEqual({ ok: true, value: touch({ event: later, touchId: "generated-2" }) });
  expect(await service.touchesFor({ ...read, limit: 1 })).toEqual(unavailable);
});

it("preserves a heartbeat timeout and reads persisted receipt time on retry", async () => {
  const clock = clockFixture();
  const memory = createMemoryWebEventRepo(clock);
  const timedOut = { ok: false, error: { code: "unavailable", message: "Heartbeat storage timed out", retryable: true } } as const;
  let offline = true;
  const repo: WebEventRepoPort = { ...memory, lastHeartbeat(input, options) {
    return offline ? Promise.resolve(timedOut) : memory.lastHeartbeat(input, options);
  } };
  const service = setup({ ...clock, repo });
  const landing = event({ properties: { pageUrl: destinationUrl } });
  expect(await service.recordTouch({ context, event: landing })).toEqual({ ok: true, value: touch({ event: landing, touchId: "generated-1" }) });
  expect(await service.destinationReadiness({ context, destinationUrl })).toEqual(timedOut);
  offline = false;
  expect(await service.destinationReadiness({ context, destinationUrl })).toEqual({ ok: true, value: { status: "ready", heartbeatAt: 1000 } });
});
