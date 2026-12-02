import { expect, it } from "vitest";
import type { AppError } from "@open-marketing/contracts";
import { createMeasureService, createMemoryPlatformReporting } from "../index.js";
import type { AttributionSummary, MeasureRepoPort, Outcome, PlatformMetricSnapshot, PlatformReportingPort } from "../index.js";
import { context, event, query, scope, snapshot, source } from "./fixtures.js";
import { createServiceFixture } from "./service-fixture.js";

const request = { context, query };
const outage = { code: "unavailable", message: "Attribution storage unavailable", retryable: true } satisfies AppError;
type Fixture = ReturnType<typeof createServiceFixture>;
type SnapshotRead = ReturnType<PlatformReportingPort["snapshot"]>;

function reportsWith(required: { fixture: Fixture; change: (snapshot: PlatformMetricSnapshot) => SnapshotRead }): PlatformReportingPort {
  return { async snapshot(input, options) {
    expect(input).toEqual(request);
    const result = await required.fixture.reports.snapshot(input, options);
    return result.ok ? required.change(result.value) : result;
  } };
}

function withSummary(required: { fixture: Fixture; respond: (summary: AttributionSummary) => Outcome<AttributionSummary> }): MeasureRepoPort {
  const { repo } = required.fixture;
  return { ...repo, async readAttribution(input, options) {
    expect(input).toEqual(request);
    const actual = await repo.readAttribution!(input, options);
    return actual.ok ? required.respond(actual.value) : actual;
  } };
}

it("rejects an invalid timezone before a provider can return otherwise compatible spend", async () => {
  const fixture = createServiceFixture({});
  const timezone = "Imaginary/Zone";
  const reports = createMemoryPlatformReporting({ snapshot: { ...snapshot, timezone } });
  const service = createMeasureService({ ...fixture, reports });
  expect(await service.reportCac({ context, query: { ...query, timezone } })).toEqual({
    ok: false, error: { code: "invalid_input", message: "Invalid reporting timezone", retryable: false },
  });
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([]);
});

it("preserves the exact platform failure and can store the same request on retry", async () => {
  const fixture = createServiceFixture({});
  const platformError = { code: "unavailable", message: "Platform reporting not ready", retryable: true } as const;
  let available = false;
  const reports = reportsWith({ fixture, async change(observation) {
    return available ? { ok: true, value: observation } : { ok: false, error: platformError };
  } });
  const service = createMeasureService({ ...fixture, reports });
  expect(await service.reportCac(request)).toEqual({ ok: false, error: platformError });
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([]);
  available = true;
  const result = await service.reportCac(request);
  expect(result.ok ? result.value.spend : result.error.code).toEqual(snapshot.spend);
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([snapshot]);
});

it("rejects a snapshot just beyond the injected clock and accepts it once the clock catches up", async () => {
  const fixture = createServiceFixture({});
  const future = { ...snapshot, retrievedAt: 301 };
  const reports = createMemoryPlatformReporting({ snapshot: future });
  const service = createMeasureService({ ...fixture, reports });
  expect(await service.reportCac(request)).toEqual({
    ok: false, error: { code: "invalid_input", message: "Snapshot retrieval is in the future", retryable: false },
  });
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([]);
  fixture.clock.set({ value: 301 });
  const result = await service.reportCac(request);
  expect(result.ok ? result.value.retrievedAt : result.error.code).toBe(301);
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([future]);
});

it("requires an attribution reader before persisting platform spend", async () => {
  const fixture = createServiceFixture({});
  const { readAttribution: _reader, ...repo } = fixture.repo;
  const service = createMeasureService({ ...fixture, repo });
  expect(await service.reportCac(request)).toEqual({
    ok: false, error: { code: "not_implemented", message: "OM attribution reader is required", retryable: false },
  });
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([]);
});

it("returns the attribution store's typed error without storing the snapshot", async () => {
  const fixture = createServiceFixture({});
  const repo = withSummary({ fixture, respond: () => ({ ok: false, error: outage }) });
  const service = createMeasureService({ ...fixture, repo });
  expect(await service.reportCac(request)).toEqual({ ok: false, error: outage });
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([]);
});

it("rejects attribution output containing a fractional acquisition count", async () => {
  const fixture = createServiceFixture({});
  const repo = withSummary({ fixture, respond: summary => ({ ok: true, value: { ...summary, conversions: 1.25 } }) });
  const service = createMeasureService({ ...fixture, repo });
  const result = await service.reportCac(request);
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([]);
});

it("rejects a valid attribution summary from a different model", async () => {
  const fixture = createServiceFixture({});
  const repo = withSummary({ fixture, respond: summary => ({ ok: true, value: { ...summary, modelVersion: "other-model" } }) });
  const service = createMeasureService({ ...fixture, repo });
  expect(await service.reportCac(request)).toEqual({
    ok: false, error: { code: "conflict", message: "Attribution model mismatch", retryable: false },
  });
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([]);
});

it("rejects the exclusive watermark end and accepts the last included instant on retry", async () => {
  const fixture = createServiceFixture({});
  let watermark = query.window.end;
  const repo = withSummary({ fixture, respond: summary => ({ ok: true, value: { ...summary, watermark } }) });
  const service = createMeasureService({ ...fixture, repo });
  expect(await service.reportCac(request)).toEqual({
    ok: false, error: { code: "invalid_input", message: "Invalid attribution watermark", retryable: false },
  });
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([]);
  watermark--;
  const result = await service.reportCac(request);
  expect(result.ok ? result.value.watermark : result.error.code).toBe(199);
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([snapshot]);
});

it("rejects an attribution watermark that predates the requested period", async () => {
  const fixture = createServiceFixture({});
  const repo = withSummary({ fixture, respond: summary => ({ ok: true, value: { ...summary, watermark: query.window.start - 1 } }) });
  const service = createMeasureService({ ...fixture, repo });
  expect(await service.reportCac(request)).toEqual({
    ok: false, error: { code: "invalid_input", message: "Invalid attribution watermark", retryable: false },
  });
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([]);
});

it("surfaces a failed snapshot append and keeps one immutable observation after retry and replay", async () => {
  const fixture = createServiceFixture({});
  let writable = false;
  const repo: MeasureRepoPort = { ...fixture.repo, async appendSnapshot(input, options) {
    expect(input).toEqual({ context, snapshot });
    if (!writable) return { ok: false, error: outage };
    return fixture.repo.appendSnapshot(input, options);
  } };
  const service = createMeasureService({ ...fixture, repo });
  expect(await service.reportCac(request)).toEqual({ ok: false, error: outage });
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([]);
  writable = true;
  const first = await service.reportCac(request);
  expect(await service.reportCac(request)).toEqual(first);
  expect(first.ok ? [first.value.conversions, first.value.cacMinorUnits] : first.error.code).toEqual([0, null]);
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([snapshot]);
});

it("divides source spend by the seeded acquisition counts and retains fractional minor units", async () => {
  const fixture = createServiceFixture({});
  let seed = 71;
  let conversions = 0;
  const repo = withSummary({ fixture, respond: summary => ({ ok: true, value: { ...summary, conversions } }) });
  const observed = { ...snapshot, spend: { ...snapshot.spend, minorUnits: 101 } };
  const reports = createMemoryPlatformReporting({ snapshot: observed });
  const service = createMeasureService({ ...fixture, repo, reports });
  for (let index = 0; index < 20; index++) {
    seed = (seed * 48271) % 2147483647;
    conversions = index === 0 ? 0 : 1 + seed % 25;
    const result = await service.reportCac(request);
    expect(result.ok ? [result.value.conversionSource, result.value.conversions, result.value.cacMinorUnits] : result.error.code).toEqual([
      "om_attribution", conversions, conversions === 0 ? null : 101 / conversions,
    ]);
  }
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([observed]);
});

it("keeps the original CAC dimensions when the caller changes the query mid-report", async () => {
  const fixture = createServiceFixture({});
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const reports = reportsWith({ fixture, async change(observation) {
    entered.resolve();
    await release.promise;
    return { ok: true, value: observation };
  } });
  const service = createMeasureService({ ...fixture, reports });
  const mutable = { ...query };
  const pending = service.reportCac({ context, query: mutable });
  await entered.promise;
  mutable.definitionId = "trial";
  release.resolve();
  const result = await pending;
  const next = await fixture.service.reportCac({ context, query: mutable });
  expect([result.ok && result.value.definitionId, next.ok && next.value.definitionId]).toEqual(["signup", "trial"]);
});

it("uses the updated attribution watermark on a second call without duplicating spend", async () => {
  const fixture = createServiceFixture({});
  const first = await fixture.service.reportCac(request);
  const converted = { ...event, occurredAt: 199 };
  await fixture.service.ingestConversion({ source, event: converted });
  const attribution = { resultId: "late-attribution", eventId: event.eventId, modelVersion: query.attributionModel, accountId: query.accountId, campaignId: "campaign-1" };
  expect(await fixture.repo.appendAttribution!({ context, sourceId: source.sourceId, result: attribution })).toEqual({ ok: true, value: attribution });
  const next = await fixture.service.reportCac(request);
  expect([first.ok && first.value.watermark, next.ok && [next.value.watermark, next.value.cacMinorUnits]]).toEqual([100, [199, 600]]);
  expect(fixture.repo.inspect({ scope }).snapshots).toEqual([snapshot]);
});

// Regression: a deadline that fires during the platform read cancels the report before the snapshot is committed.
it("does not commit platform spend when the deadline fires during the platform read", async () => {
  const fixture = createServiceFixture({});
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const deadline = new AbortController();
  const reports = reportsWith({ fixture, async change(observation) {
    entered.resolve();
    await release.promise;
    return { ok: true, value: observation };
  } });
  const service = createMeasureService({ ...fixture, reports });
  const pending = service.reportCac(request, { signal: deadline.signal });
  await entered.promise;
  deadline.abort(new DOMException("Deadline elapsed", "TimeoutError"));
  release.resolve();
  const result = await pending;
  expect([result.ok ? result.value : result.error.code, fixture.repo.inspect({ scope }).snapshots]).toEqual(["cancelled", []]);
});
