import { expect, it } from "vitest";
import { createMeasureService, createMemoryConversionSourceAuthentication, createMemoryMeasureRepo } from "../index.js";
import type { ConversionReceipt, MeasureRepoPort } from "../index.js";
import { consent, context, event, scope, source } from "./fixtures.js";
import { createServiceFixture } from "./service-fixture.js";

const accepted = { eventId: event.eventId, status: "accepted", jobId: "conversion-job-1" };
const empty = { events: [], jobs: [], snapshots: [] };

it("retains only the originally accepted payload and job after a duplicate and a conflict", async () => {
  const { service, repo, policy } = createServiceFixture({});
  policy.replace({ evidence: [{ ...consent, identifierKeys: ["click_id", "email"] }] });
  const original = { ...event, identifierDigests: { click_id: "a".repeat(64), email: "b".repeat(64) } };
  const first = await service.ingestConversion({ source, event: original });
  const reordered = { ...original, identifierDigests: { email: "b".repeat(64), click_id: "a".repeat(64) } };
  const duplicate = await service.ingestConversion({ source, event: reordered });
  const conflict = await service.ingestConversion({ source, event: { ...reordered, orderRef: "changed-order" } });
  expect([first, duplicate, conflict, repo.inspect({ scope })]).toEqual([
    { ok: true, value: accepted },
    { ok: true, value: { ...accepted, status: "duplicate" } },
    { ok: false, error: { code: "conflict", message: "Conflicting duplicate conversion", retryable: false } },
    { events: [original], jobs: [accepted], snapshots: [] },
  ]);
});

it("accepts seeded historical timestamps and now while rejecting future timestamps before storage", async () => {
  const { service, repo } = createServiceFixture({});
  let seed = 917;
  let job = 0;
  const events = [];
  const jobs = [];
  for (let index = 0; index < 25; index++) {
    seed = (seed * 48271) % 2147483647;
    const offset = index === 0 ? 0 : seed % 201 - 100;
    const input = { ...event, eventId: "seeded-" + index, occurredAt: 300 + offset };
    const result = await service.ingestConversion({ source, event: input });
    if (offset > 0) {
      expect(result).toEqual({ ok: false, error: { code: "invalid_input", message: "Conversion occurs in the future", retryable: false } });
    } else {
      const receipt = { eventId: input.eventId, status: "accepted", jobId: "conversion-job-" + ++job };
      expect(result).toEqual({ ok: true, value: receipt });
      events.push(input);
      jobs.push(receipt);
    }
  }
  expect(repo.inspect({ scope })).toEqual({ events, jobs, snapshots: [] });
});

it("requires an authenticator even with valid consent and an empty inbox", async () => {
  const fixture = createServiceFixture({});
  const service = createMeasureService(fixture);
  expect(await service.ingestConversion({ source, event })).toEqual({
    ok: false, error: { code: "unauthenticated", message: "Source authenticator is required", retryable: false },
  });
  expect(fixture.repo.inspect({ scope })).toEqual(empty);
});

it("preserves the source registry failure and accepts the event after the registry recovers", async () => {
  const fixture = createServiceFixture({});
  const authentication = createMemoryConversionSourceAuthentication({ sources: Array.from({ length: 1001 }, () => source) });
  const service = createMeasureService(fixture, { authentication });
  expect(await service.ingestConversion({ source, event })).toEqual({
    ok: false, error: { code: "limit_exceeded", message: "Source registry limit", retryable: false },
  });
  expect(fixture.repo.inspect({ scope })).toEqual(empty);
  authentication.replace({ sources: [source] });
  expect(await service.ingestConversion({ source, event })).toEqual({ ok: true, value: accepted });
});

it("rejects malformed affirmative authentication evidence before storing the event", async () => {
  const fixture = createServiceFixture({});
  const service = createMeasureService(fixture, { authentication: {
    async verify(input, options) {
      const result = await fixture.authentication.verify(input, options);
      if (!result.ok || !result.value.authenticated) return result;
      return { ok: true, value: { authenticated: true, unverifiedClaim: true } };
    },
  } });
  const result = await service.ingestConversion({ source, event });
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
  expect(fixture.repo.inspect({ scope })).toEqual(empty);
});

it("rejects the stale source revision even though its subject has current consent", async () => {
  const fixture = createServiceFixture({});
  expect(await fixture.service.ingestConversion({ source: { ...source, authenticationRevision: 0 }, event })).toEqual({
    ok: false, error: { code: "unauthenticated", message: "Source authentication denied", retryable: false },
  });
  expect(fixture.repo.inspect({ scope })).toEqual(empty);
});

it("returns the consent port's typed failure without storing conversion intent", async () => {
  const fixture = createServiceFixture({});
  fixture.policy.replace({ evidence: Array.from({ length: 1001 }, () => consent) });
  expect(await fixture.service.ingestConversion({ source, event })).toEqual({
    ok: false, error: { code: "unavailable", message: "Bounded consent evidence and clock are required", retryable: false },
  });
  expect(fixture.repo.inspect({ scope })).toEqual(empty);
});

it("rejects malformed affirmative consent evidence before storing conversion intent", async () => {
  const fixture = createServiceFixture({});
  const service = createMeasureService({ ...fixture, policy: {
    async assess(input, options) {
      const result = await fixture.policy.assess(input, options);
      if (!result.ok || !result.value.allowed) return result;
      return { ok: true, value: { allowed: true, reason: "z".repeat(257) } };
    },
  } }, { authentication: fixture.authentication });
  const result = await service.ingestConversion({ source, event });
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
  expect(fixture.repo.inspect({ scope })).toEqual(empty);
});

it("denies withdrawn consent for a previously accepted event without changing the durable receipt", async () => {
  const fixture = createServiceFixture({});
  expect(await fixture.service.ingestConversion({ source, event })).toEqual({ ok: true, value: accepted });
  fixture.policy.replace({ evidence: [{ ...consent, withdrawn: true }] });
  expect(await fixture.service.ingestConversion({ source, event })).toEqual({
    ok: false, error: { code: "forbidden", message: "Purpose-bound measurement consent denied", retryable: false },
  });
  expect(fixture.repo.inspect({ scope })).toEqual({ events: [event], jobs: [accepted], snapshots: [] });
});

it("leaves the inbox and job empty when a deadline expires during consent", async () => {
  const fixture = createServiceFixture({});
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const deadline = new AbortController();
  const service = createMeasureService({ ...fixture, policy: {
    async assess(input, options) {
      const assessment = await fixture.policy.assess(input, options);
      entered.resolve();
      await release.promise;
      return assessment;
    },
  } }, { authentication: fixture.authentication });
  const pending = service.ingestConversion({ source, event }, { signal: deadline.signal });
  await entered.promise;
  deadline.abort(new DOMException("Deadline elapsed", "TimeoutError"));
  release.resolve();
  expect(await pending).toEqual({ ok: false, error: { code: "cancelled", message: "Measurement ingestion cancelled", retryable: false } });
  expect(fixture.repo.inspect({ scope })).toEqual(empty);
});

it("commits the original parsed input when the caller edits the event during authentication", async () => {
  const fixture = createServiceFixture({});
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const service = createMeasureService(fixture, { authentication: {
    async verify(input, options) {
      const verified = await fixture.authentication.verify(input, options);
      entered.resolve();
      await release.promise;
      return verified;
    },
  } });
  const submitted = { ...event };
  const pending = service.ingestConversion({ source, event: submitted });
  await entered.promise;
  submitted.eventId = "edited-during-verification";
  release.resolve();
  expect(await pending).toEqual({ ok: true, value: accepted });
  expect(await service.ingestConversion({ source, event: submitted })).toEqual({
    ok: true, value: { ...accepted, eventId: submitted.eventId, jobId: "conversion-job-2" },
  });
  expect(fixture.repo.inspect({ scope }).events).toEqual([event, submitted]);
});

it("preserves the repository allocation failure and commits the original event on retry", async () => {
  const fixture = createServiceFixture({});
  let canAllocate = false;
  const repo = createMemoryMeasureRepo({ ids: { next() {
    if (!canAllocate) throw new Error("fixture allocator is offline");
    return "recovered-job";
  } } });
  const service = createMeasureService({ ...fixture, repo }, { authentication: fixture.authentication });
  expect(await service.ingestConversion({ source, event })).toEqual({
    ok: false, error: { code: "unavailable", message: "Measurement ID allocation failed", retryable: false, cause: "Error" },
  });
  expect(repo.inspect({ scope })).toEqual(empty);
  canAllocate = true;
  const receipt = { ...accepted, jobId: "recovered-job" };
  expect(await service.ingestConversion({ source, event })).toEqual({ ok: true, value: receipt });
  expect(repo.inspect({ scope })).toEqual({ events: [event], jobs: [receipt], snapshots: [] });
});

function withReceipt(required: { fixture: ReturnType<typeof createServiceFixture>; change: (receipt: ConversionReceipt) => ConversionReceipt }) {
  const { fixture } = required;
  const repo: MeasureRepoPort = { ...fixture.repo, async appendConversion(input, options) {
    const result = await fixture.repo.appendConversion(input, options);
    return result.ok ? { ok: true, value: required.change(result.value) } : result;
  } };
  return createMeasureService({ ...fixture, repo }, { authentication: fixture.authentication });
}

it("rejects a stored receipt with an invalid job ID", async () => {
  const fixture = createServiceFixture({});
  const service = withReceipt({ fixture, change: receipt => ({ ...receipt, jobId: "" }) });
  const result = await service.ingestConversion({ source, event });
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
  expect(fixture.repo.inspect({ scope }).jobs).toEqual([accepted]);
});

it("rejects a stored receipt that names a different conversion", async () => {
  const fixture = createServiceFixture({});
  const service = withReceipt({ fixture, change: receipt => ({ ...receipt, eventId: "wrong-event" }) });
  expect(await service.ingestConversion({ source, event })).toEqual({
    ok: false, error: { code: "conflict", message: "Conversion receipt identity mismatch", retryable: false },
  });
  expect(fixture.repo.inspect({ scope }).events).toEqual([event]);
});

it("preserves the event correlation when the authenticated source has no call context", async () => {
  const fixture = createServiceFixture({});
  const noContext = { ...source, context: undefined };
  const service = createMeasureService({ ...fixture, policy: {
    async assess(input, options) {
      expect(input).toEqual({
        context: { ...context, principal: { kind: "service", serviceId: source.sourceId }, correlationId: event.eventId, traceId: event.eventId },
        event,
      });
      return fixture.policy.assess(input, options);
    },
  } }, { authentication: fixture.authentication });
  expect(await service.ingestConversion({ source: noContext, event })).toEqual({ ok: true, value: accepted });
  expect(fixture.repo.inspect({ scope }).events).toEqual([event]);
});

it("returns the same durable job when two submissions overlap on one conversion identity", async () => {
  const { service, repo } = createServiceFixture({});
  const [first, second] = await Promise.all([
    service.ingestConversion({ source, event }), service.ingestConversion({ source, event: structuredClone(event) }),
  ]);
  expect([first, second]).toEqual([
    { ok: true, value: accepted },
    { ok: true, value: { ...accepted, status: "duplicate" } },
  ]);
  expect(repo.inspect({ scope })).toEqual({ events: [event], jobs: [accepted], snapshots: [] });
});
