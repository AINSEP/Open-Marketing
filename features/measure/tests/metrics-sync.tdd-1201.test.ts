import { expect, it } from "vitest";
import type { AppError, MetricBatch, ObserverEvent, PluginCapability } from "@open-marketing/contracts";
import { createMemoryMetricsRepo, syncMetrics } from "../index.js";
import type { MetricSyncRequest, MetricsRepoPort } from "../index.js";
import { context, metricsBatch, metricsClock, metricsNow, metricsQuery, metricsRequest } from "./fixtures.js";

type Capability = PluginCapability<"report.metrics.v1">;
type Fixture = ReturnType<typeof setup>;

const readQuery = { context, query: { ...metricsQuery, grain: "campaign" as const } };
const stored = { ok: true, value: { syncId: "sync-1", status: "stored" } };
const cancelled = { ok: false, error: { code: "cancelled", message: "Reporting cancelled", retryable: false } };
const portError = { code: "unavailable", message: "Reporting store unavailable", retryable: true } satisfies AppError;

function setup(required: { batch?: MetricBatch; onReport?: Capability } = {}) {
  const batch = required.batch ?? metricsBatch;
  const request = metricsRequest({ batch });
  const repo = createMemoryMetricsRepo({});
  const report: Capability = async (input, options) => {
    expect(input).toEqual({
      context, connection: { connectionId: batch.connectionId, accountId: batch.accountId },
      input: { grain: batch.grain, days: batch.days },
    });
    return required.onReport ? required.onReport(input, options) : { ok: true, value: batch };
  };
  return { context, request, report, repo, clock: metricsClock };
}

async function evidence({ repo }: { repo: MetricsRepoPort }) {
  const read = await repo.readDays(readQuery);
  if (!read.ok) throw new Error(read.error.message);
  return read.value.map(({ day, syncId, batch }) => [day, syncId, batch.rows[0]?.metrics.spend]);
}

it("rejects a sync without a caller deadline before publishing any observation", async () => {
  const fixture = setup();
  const unavailable = {
    ok: false, error: { code: "invalid_input", message: "Caller-enforced reporting deadline is required", retryable: false },
  };
  expect(await syncMetrics(fixture)).toEqual(unavailable);
  expect(await syncMetrics(fixture, {})).toEqual(unavailable);
  expect(await evidence(fixture)).toEqual([]);
});

it("rejects malformed caller context with an empty store", async () => {
  const fixture = setup();
  const result = await syncMetrics({ ...fixture, context: { ...context, traceId: "" } }, { signal: new AbortController().signal });
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
  expect(await evidence(fixture)).toEqual([]);
});

it("leaves the store empty when a deadline has expired before sync begins", async () => {
  const fixture = setup({ async onReport() { throw new Error("Deadline already expired"); } });
  expect(await syncMetrics(fixture, { signal: AbortSignal.abort(new DOMException("Deadline elapsed", "TimeoutError")) })).toEqual(cancelled);
  expect(await evidence(fixture)).toEqual([]);
});

it("discards a capability response that arrives after the caller deadline", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const deadline = new AbortController();
  const fixture = setup({ async onReport(_input, options) {
    expect(options?.signal).toBe(deadline.signal);
    entered.resolve();
    await release.promise;
    return { ok: false, error: { code: "unavailable", message: "Late provider response", retryable: true } };
  } });
  const pending = syncMetrics(fixture, { signal: deadline.signal });
  await entered.promise;
  deadline.abort(new DOMException("Deadline elapsed", "TimeoutError"));
  release.resolve();
  expect(await pending).toEqual(cancelled);
  expect(await evidence(fixture)).toEqual([]);
});

it("keeps a pending sync bound to the original request while the caller changes it", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fixture = setup({ async onReport() {
    entered.resolve();
    await release.promise;
    return { ok: true, value: metricsBatch };
  } });
  const original: MetricSyncRequest = structuredClone(fixture.request);
  const pending = syncMetrics({ ...fixture, request: original }, { signal: new AbortController().signal });
  await entered.promise;
  original.syncId = "next-sync";
  original.input.days.end = "2026-10-02";
  release.resolve();
  expect(await pending).toEqual(stored);
  expect(await evidence(fixture)).toEqual([
    ["2026-10-01", "sync-1", "9007199254740993"], ["2026-10-02", "sync-1", "7"],
  ]);
});

it("keeps provider retryability on an unavailable account", async () => {
  const error = { code: "unavailable", message: "Provider account is reconnecting", retryable: true } as const;
  const fixture = setup({ async onReport() { return { ok: false, error }; } });
  expect(await syncMetrics(fixture, { signal: new AbortController().signal })).toEqual({ ok: false, error });
  expect(await evidence(fixture)).toEqual([]);
});

it("returns invalid_input for a capability failure envelope missing retryability", async () => {
  const fixture = setup({ async onReport() {
    return { ok: false, error: { code: "unavailable", message: "Incomplete provider error" } } as Awaited<ReturnType<Capability>>;
  } });
  const result = await syncMetrics(fixture, { signal: new AbortController().signal });
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
  expect(await evidence(fixture)).toEqual([]);
});

it("accepts retrieval at the injected clock and preserves the exact stored spend", async () => {
  const fixture = setup({ batch: { ...metricsBatch, retrievedAt: metricsNow } });
  expect(await syncMetrics(fixture, { signal: new AbortController().signal })).toEqual(stored);
  expect(await evidence(fixture)).toEqual([
    ["2026-10-01", "sync-1", "9007199254740993"], ["2026-10-02", "sync-1", "7"],
  ]);
});

it("retries a failed write and replays the committed sync without replacing its day evidence", async () => {
  const fixture = setup();
  const repo = failFirstWrite(fixture);
  const options = { signal: new AbortController().signal };
  expect(await syncMetrics({ ...fixture, repo }, options)).toEqual({ ok: false, error: portError });
  expect(await evidence(fixture)).toEqual([]);
  expect(await syncMetrics({ ...fixture, repo }, options)).toEqual(stored);
  expect(await syncMetrics({ ...fixture, repo }, options)).toEqual({ ok: true, value: { syncId: "sync-1", status: "existing" } });
  expect(await evidence(fixture)).toEqual([
    ["2026-10-01", "sync-1", "9007199254740993"], ["2026-10-02", "sync-1", "7"],
  ]);
});

function failFirstWrite({ repo, request }: Fixture): MetricsRepoPort {
  let failed = false;
  return { ...repo, async append(input, options) {
    expect(input).toEqual({ context, request, batch: metricsBatch });
    if (failed) return repo.append(input, options);
    failed = true;
    return { ok: false, error: portError };
  } };
}

it("retains the committed receipt and telemetry context when the observer throws", async () => {
  const fixture = setup();
  const observed: ObserverEvent[] = [];
  const observer = { observe(record: ObserverEvent) {
    observed.push(record);
    throw new Error("Observer unavailable");
  } };
  expect(await syncMetrics(fixture, { signal: new AbortController().signal, observer })).toEqual(stored);
  expect(observed).toEqual([{
    operation: "measure.sync_metrics", outcome: "succeeded", correlationId: context.correlationId, traceId: context.traceId, runId: undefined,
  }]);
  expect(await evidence(fixture)).toEqual([
    ["2026-10-01", "sync-1", "9007199254740993"], ["2026-10-02", "sync-1", "7"],
  ]);
});
