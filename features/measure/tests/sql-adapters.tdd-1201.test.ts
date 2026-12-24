import { describe, expect, it } from "vitest";
import type { ObserverEvent } from "@open-marketing/contracts";
import { createFakeClock } from "@open-marketing/om-clock";
import {
  createSqlConversionDeliveryState, createSqlMeasureAudit, createSqlMeasureJob, createSqlMeasureRepo,
  createSqlMeasurementGrant, createSqlTrackedLink,
} from "../index.js";
import type { ConversionDispatchRecord, MeasureTransactionalJobPort } from "../index.js";
import { sqlBoundary, unwrap } from "../src/adapters/sql-boundary.js";
import { context, createIds, event, grant, query, serviceContext, snapshot, source } from "./fixtures.js";
import { createSqlFixture } from "./sql-fixture.js";

function error({ code, message }: { code: string; message: string }) {
  return { ok: false as const, error: { code, message, retryable: false } };
}
const invalid = error({ code: "invalid_input", message: "Boundary validation failed" });
const thrown = error({ code: "unavailable", message: "Measurement boundary failed" });
const unavailable = { ...thrown, error: { ...thrown.error, cause: "Error" } };
const cancelled = error({ code: "cancelled", message: "Measurement operation cancelled" });
const foreignScope = { ...context.scope, workspaceId: "foreign" };
const foreignContext = { ...context, scope: foreignScope };

describe("SQL boundary transaction contract", () => {
  it("returns the original domain denial only after the transaction rolls back", async () => {
    const fixture = createSqlFixture({});
    const denial = { ok: false, error: { code: "forbidden", message: "Fixture rejected the transaction", retryable: false } } as const;
    const result = await sqlBoundary({
      context, operation: "fixture.rollback",
      work: () => fixture.database.transaction({ async work({ session }) {
        await session.query({ text: "INSERT INTO fixture_jobs VALUES ($1,$2,$3,$4,$5,$6)", values: ["scope", "source", "event", "job", "identity", "{}"] });
        return unwrap({ outcome: denial });
      } }),
    });
    expect(result).toEqual(denial);
    expect(fixture.handle.prepare("SELECT job_id FROM fixture_jobs WHERE event_id='event'").get()).toBeUndefined();
  });

  it("does not turn a driver cleanup failure into a known domain denial", async () => {
    const result = await sqlBoundary({
      context, operation: "fixture.cleanup",
      async work() {
        const denial = { ok: false, error: { code: "forbidden", message: "Rejected", retryable: false } } as const;
        try { unwrap({ outcome: denial }); }
        catch (cause) { throw Object.assign(new Error("private cleanup details", { cause }), { code: "rollback_failed" }); }
      },
    });
    expect(result).toEqual(unavailable);
  });
});

const firstClaim: ConversionDispatchRecord = {
  deliveryId: "sql-delivery", eventId: event.eventId, subjectId: event.subjectId, identity: "b".repeat(64),
  status: "dispatching", recordedAt: 300,
};
const firstClaimInput = { context: serviceContext, record: firstClaim };
const readClaim = { context: serviceContext, deliveryId: firstClaim.deliveryId };

describe("SQLite delivery ledger and audit", () => {
  it("refuses a pre-settled first claim and leaves the ID available", async () => {
    const ledger = createSqlConversionDeliveryState(createSqlFixture({}));
    expect(await ledger.begin({ ...firstClaimInput, record: { ...firstClaim, status: "delivered" } }))
      .toEqual(error({ code: "invalid_input", message: "Claim must begin dispatching" }));
    expect(await ledger.read(readClaim)).toEqual({ ok: true, value: null });
    expect(await ledger.begin(firstClaimInput)).toEqual({ ok: true, value: { acquired: true, record: firstClaim } });
  });

  it("rejects malformed claim evidence on read, begin and append", async () => {
    const ledger = createSqlConversionDeliveryState(createSqlFixture({}));
    const malformed = { ...firstClaimInput, record: { ...firstClaim, identity: "raw-identifier" } };
    expect(await ledger.read({ ...readClaim, deliveryId: "" })).toEqual(invalid);
    expect(await ledger.begin(malformed)).toEqual(invalid);
    expect(await ledger.append(malformed)).toEqual(invalid);
    expect(await ledger.read(readClaim)).toEqual({ ok: true, value: null });
  });

  it("rejects a stored zero ledger version and accepts the repaired version", async () => {
    const fixture = createSqlFixture({});
    const ledger = createSqlConversionDeliveryState(fixture);
    expect(await ledger.begin(firstClaimInput)).toEqual({ ok: true, value: { acquired: true, record: firstClaim } });
    fixture.handle.exec("UPDATE measure_conversion_delivery SET version=0");
    expect(await ledger.read(readClaim)).toEqual(error({ code: "invalid_input", message: "Invalid delivery ledger version" }));
    fixture.handle.exec("UPDATE measure_conversion_delivery SET version=1");
    expect(await ledger.read(readClaim)).toEqual({ ok: true, value: firstClaim });
  });

  it("serializes overlapping claims and returns the winning immutable evidence", async () => {
    const fixture = createSqlFixture({});
    const first = createSqlConversionDeliveryState(fixture);
    const second = createSqlConversionDeliveryState(fixture);
    const later = { ...firstClaim, recordedAt: 302 };
    expect(await Promise.all([first.begin(firstClaimInput), second.begin({ ...firstClaimInput, record: later })]))
      .toEqual([{ ok: true, value: { acquired: true, record: firstClaim } }, { ok: true, value: { acquired: false, record: firstClaim } }]);
    expect(await second.read(readClaim)).toEqual({ ok: true, value: firstClaim });
  });

  it("round-trips the newest delivery version and preserves earlier diagnostics", async () => {
    const fixture = createSqlFixture({});
    const ledger = createSqlConversionDeliveryState(fixture);
    const pending = { ...firstClaim, diagnostics: { accepted: true, processed: null, attributed: false, observedAt: 301 } };
    const delivered = { ...firstClaim, status: "delivered" as const, receiptId: "receipt-sql", recordedAt: 302,
      diagnostics: { accepted: false, processed: true, attributed: null, observedAt: 302 } };
    expect(await ledger.begin({ ...firstClaimInput, record: pending })).toEqual({ ok: true, value: { acquired: true, record: pending } });
    const final = { ...delivered, diagnostics: { accepted: true, processed: true, attributed: false, observedAt: 302 } };
    expect(await ledger.append({ ...firstClaimInput, record: delivered })).toEqual({ ok: true, value: final });
    expect(await createSqlConversionDeliveryState(fixture).read(readClaim)).toEqual({ ok: true, value: final });
    const original = fixture.handle.prepare<[], { record_json: string }>("SELECT record_json FROM measure_conversion_delivery WHERE version=1").get();
    expect(JSON.parse(original!.record_json)).toEqual(pending);
  });

  it("preserves the supplied audit timestamp and trace in the durable row", async () => {
    const fixture = createSqlFixture({});
    const audit = createSqlMeasureAudit({ database: fixture.database, clock: createFakeClock({ initial: 917 }), ids: createIds({ prefix: "audit" }) });
    const traced = { ...context, traceId: "dispatch-trace", correlationId: "dispatch-correlation", runId: "dispatch-run" };
    const entry = { context: traced, operationId: firstClaim.deliveryId, outcome: "dispatch_pending" };
    expect(await audit.record(entry)).toEqual({ ok: true, value: undefined });
    const row = fixture.handle.prepare("SELECT operation_id,outcome,context_json,recorded_at FROM measure_egress_audit WHERE audit_id='audit-1'").get();
    expect(row).toEqual({ operation_id: firstClaim.deliveryId, outcome: entry.outcome, context_json: JSON.stringify(traced), recorded_at: 917 });
  });

  it("refuses invalid audit context even when the write was already cancelled", async () => {
    const fixture = createSqlFixture({});
    const audit = createSqlMeasureAudit({ database: fixture.database, clock: createFakeClock({ initial: 300 }), ids: createIds({}) });
    const badContext = { ...context, traceId: "" };
    expect(await audit.record({ context: badContext, operationId: firstClaim.deliveryId, outcome: "dispatch_pending" }, { signal: AbortSignal.abort() }))
      .toEqual(invalid);
    expect(fixture.handle.prepare("SELECT outcome FROM measure_egress_audit").all()).toEqual([]);
  });

  it("observes durable claim, append, read and audit with the caller's trace", async () => {
    const fixture = createSqlFixture({});
    const entries: ObserverEvent[] = [];
    const options = { observer: { observe: (entry: ObserverEvent) => entries.push(entry) } };
    const ledger = createSqlConversionDeliveryState(fixture, options);
    const audit = createSqlMeasureAudit({ database: fixture.database, clock: createFakeClock({ initial: 300 }), ids: createIds({}) }, options);
    expect(await ledger.begin(firstClaimInput)).toEqual({ ok: true, value: { acquired: true, record: firstClaim } });
    const record = { ...firstClaim, status: "unknown" as const };
    expect(await ledger.append({ ...firstClaimInput, record })).toEqual({ ok: true, value: record });
    expect(await ledger.read(readClaim)).toEqual({ ok: true, value: record });
    expect(await audit.record({ context, operationId: record.deliveryId, outcome: "dispatch_unknown" })).toEqual({ ok: true, value: undefined });
    const trace = { correlationId: context.correlationId, traceId: context.traceId, runId: undefined };
    expect(entries).toEqual([
      { ...trace, operation: "measure.sql.claimDelivery", outcome: "succeeded" },
      { ...trace, operation: "measure.sql.appendDelivery", outcome: "succeeded" },
      { ...trace, operation: "measure.sql.readDelivery", outcome: "succeeded" },
      { ...trace, operation: "measure.sql.audit", outcome: "succeeded" },
    ]);
  });

  it("refuses invalid audit identifiers before a cancelled request could write", async () => {
    const fixture = createSqlFixture({});
    const audit = createSqlMeasureAudit({ database: fixture.database, clock: createFakeClock({ initial: 300 }), ids: createIds({}) });
    const options = { signal: AbortSignal.abort() };
    const valid = { context, operationId: firstClaim.deliveryId, outcome: "dispatch_pending" };
    expect(await audit.record({ ...valid, operationId: "" }, options)).toEqual(invalid);
    expect(await audit.record({ ...valid, outcome: "" }, options)).toEqual(invalid);
    expect(await audit.record(valid, options)).toEqual(cancelled);
    expect(fixture.handle.prepare("SELECT operation_id,outcome FROM measure_egress_audit").all()).toEqual([]);
  });
});

describe("SQLite grant port", () => {
  it("keeps the first revocation timestamp through repeat revocation and identical grant retry", async () => {
    const fixture = createSqlFixture({});
    const clock = createFakeClock({ initial: 300 });
    const port = createSqlMeasurementGrant({ database: fixture.database, clock });
    const revoke = { context, grantId: grant.grantId };
    const revoked = { ok: true, value: { ...grant, revoked: true } };
    expect(await port.grant({ context, grant })).toEqual({ ok: true, value: grant });
    expect(await port.revoke(revoke)).toEqual(revoked);
    clock.advance({ milliseconds: 50 });
    expect(await port.revoke(revoke)).toEqual(revoked);
    expect(await port.grant({ context, grant })).toEqual(revoked);
    expect(fixture.handle.prepare("SELECT revoked_at FROM measure_grant WHERE grant_id=?").get(grant.grantId)).toEqual({ revoked_at: 300 });
  });

  it("fails closed when SQLite ignores a grant insert and reads back the later retry", async () => {
    const fixture = createSqlFixture({});
    const port = createSqlMeasurementGrant({ database: fixture.database, clock: createFakeClock({ initial: 300 }) });
    const current = { context: serviceContext, grantId: grant.grantId };
    fixture.handle.exec("CREATE TRIGGER ignore_grant BEFORE INSERT ON measure_grant BEGIN SELECT RAISE(IGNORE); END");
    expect(await port.grant({ context, grant })).toEqual(unavailable);
    expect(await port.current(current)).toEqual(error({ code: "forbidden", message: "Measurement grant not found" }));
    fixture.handle.exec("DROP TRIGGER ignore_grant");
    expect(await port.grant({ context, grant })).toEqual({ ok: true, value: grant });
    expect(await port.current(current)).toEqual({ ok: true, value: grant });
  });

  it("reports grant lifecycle and failed scoped lookup using the service trace", async () => {
    const fixture = createSqlFixture({});
    const entries: ObserverEvent[] = [];
    const port = createSqlMeasurementGrant(
      { database: fixture.database, clock: createFakeClock({ initial: 300 }) },
      { observer: { observe: entry => entries.push(entry) } },
    );
    expect(await port.grant({ context, grant })).toEqual({ ok: true, value: grant });
    expect(await port.current({ context: { ...serviceContext, scope: foreignScope }, grantId: grant.grantId }))
      .toEqual(error({ code: "forbidden", message: "Measurement grant not found" }));
    expect(await port.revoke({ context, grantId: grant.grantId })).toEqual({ ok: true, value: { ...grant, revoked: true } });
    expect(await port.list({ context, query: { limit: 1 } })).toEqual({ ok: true, value: { items: [{ ...grant, revoked: true }], cursor: null } });
    const trace = { correlationId: context.correlationId, traceId: context.traceId, runId: undefined };
    expect(entries).toEqual([
      { ...trace, operation: "measure.sql.grant", outcome: "succeeded" },
      { ...trace, operation: "measure.sql.currentGrant", outcome: "forbidden" },
      { ...trace, operation: "measure.sql.revokeGrant", outcome: "succeeded" },
      { ...trace, operation: "measure.sql.listGrants", outcome: "succeeded" },
    ]);
  });

  it("keyset-pages a seeded insertion order with complete scoped grant values", async () => {
    const fixture = createSqlFixture({});
    const port = createSqlMeasurementGrant({ database: fixture.database, clock: createFakeClock({ initial: 300 }) });
    let seed = 41;
    const grants = Array.from({ length: 9 }, (_, index) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return { ...grant, grantId: "grant-" + seed.toString(16), expiresAt: 1500 + index * 7 };
    });
    for (const value of grants) expect(await port.grant({ context, grant: value })).toEqual({ ok: true, value });
    const foreign = { ...grants[0]!, scope: foreignScope, expiresAt: 9000 };
    expect(await port.grant({ context: foreignContext, grant: foreign })).toEqual({ ok: true, value: foreign });
    const sorted = [...grants].sort((left, right) => left.grantId.localeCompare(right.grantId));
    let cursor: string | undefined;
    for (let offset = 0; offset < sorted.length; offset += 2) {
      const items = sorted.slice(offset, offset + 2);
      const next = offset + 2 < sorted.length ? items.at(-1)!.grantId : null;
      expect(await port.list({ context, query: { limit: 2, cursor } })).toEqual({ ok: true, value: { items, cursor: next } });
      cursor = next ?? undefined;
    }
  });
});

describe("SQLite standalone jobs port", () => {
  it("returns a typed enqueue failure and atomically saves the same traced job on retry", async () => {
    const fixture = createSqlFixture({});
    const port = createSqlMeasureJob(fixture);
    fixture.failNextEnqueue();
    const args = { source, event };
    expect(await port.enqueue(args)).toEqual(error({ code: "unavailable", message: "Injected enqueue failure" }));
    const job = { ok: true, value: { jobId: "sql-job-1" } };
    expect(await port.enqueue(args)).toEqual(job);
    expect(await port.enqueue(args)).toEqual(job);
    expect(fixture.handle.prepare("SELECT source_id,event_id,job_id,context_json FROM fixture_jobs WHERE event_id=?").get(event.eventId))
      .toEqual({ source_id: source.sourceId, event_id: event.eventId, job_id: "sql-job-1", context_json: JSON.stringify(context) });
  });

  it("reports the enqueue outcome with the verified source trace", async () => {
    const fixture = createSqlFixture({});
    const entries: ObserverEvent[] = [];
    const port = createSqlMeasureJob(fixture, { observer: { observe: entry => entries.push(entry) } });
    expect(await port.enqueue({ source, event })).toEqual({ ok: true, value: { jobId: "sql-job-1" } });
    expect(entries).toEqual([{
      operation: "measure.sql.enqueue", outcome: "succeeded", correlationId: context.correlationId, traceId: context.traceId, runId: undefined,
    }]);
  });

  it("rejects a contradictory source context before writing an outbox job", async () => {
    const fixture = createSqlFixture({});
    const port = createSqlMeasureJob(fixture);
    expect(await port.enqueue({ source: { ...source, context: foreignContext }, event }))
      .toEqual(error({ code: "forbidden", message: "Source context scope mismatch" }));
    expect(fixture.handle.prepare("SELECT job_id FROM fixture_jobs WHERE event_id=?").get(event.eventId)).toBeUndefined();
  });
});

const linkOrigin = "https://shop.example";
const linkRequest = { destinationUrl: linkOrigin + "/signup?utm_source=old", campaignId: "campaign-actual", utm: { utm_source: "new source" } };

describe("SQLite tracked link port", () => {
  it("isolates a shared link ID across workspaces and round-trips each campaign and URL", async () => {
    const fixture = createSqlFixture({});
    const port = createSqlTrackedLink({ ...fixture, ids: { next: () => "shared-link" }, baseUrl: "https://om.example/l/", allowedOrigins: [linkOrigin] });
    const original = { linkId: "shared-link", url: "https://om.example/l/shared-link", destinationUrl: linkOrigin + "/signup?utm_source=new+source", campaignId: "campaign-actual" };
    const foreign = { ...original, campaignId: "other-campaign", destinationUrl: linkOrigin + "/other?utm_source=new+source" };
    expect(await port.create({ context, request: linkRequest })).toEqual({ ok: true, value: original });
    expect(await port.create({ context: foreignContext, request: { ...linkRequest, campaignId: foreign.campaignId, destinationUrl: linkOrigin + "/other" } }))
      .toEqual({ ok: true, value: foreign });
    expect(await port.resolve!({ context, linkId: original.linkId })).toEqual({ ok: true, value: original });
    expect(await port.resolve!({ context: foreignContext, linkId: foreign.linkId })).toEqual({ ok: true, value: foreign });
  });

  it("reports observed link creation and foreign lookup denial with the caller's trace", async () => {
    const fixture = createSqlFixture({});
    const entries: ObserverEvent[] = [];
    const port = createSqlTrackedLink(
      { ...fixture, ids: createIds({ prefix: "tracked" }), baseUrl: "https://om.example/l/", allowedOrigins: [linkOrigin] },
      { observer: { observe: entry => entries.push(entry) } },
    );
    const linkId = "tracked-1";
    expect(await port.create({ context, request: linkRequest })).toEqual({
      ok: true, value: { linkId, url: "https://om.example/l/tracked-1", destinationUrl: linkOrigin + "/signup?utm_source=new+source", campaignId: "campaign-actual" },
    });
    expect(await port.resolve!({ context: foreignContext, linkId })).toEqual(error({ code: "unavailable", message: "Tracked link not found" }));
    const trace = { correlationId: context.correlationId, traceId: context.traceId, runId: undefined };
    expect(entries).toEqual([
      { ...trace, operation: "measure.sql.createLink", outcome: "succeeded" },
      { ...trace, operation: "measure.sql.resolveLink", outcome: "unavailable" },
    ]);
  });

  it("cannot resolve a link whose insert failed and resolves it after retry", async () => {
    const fixture = createSqlFixture({});
    const port = createSqlTrackedLink({ ...fixture, ids: { next: () => "retry-link" }, baseUrl: "https://om.example/l/", allowedOrigins: [linkOrigin] });
    const linkId = "retry-link";
    fixture.handle.exec("CREATE TRIGGER reject_link BEFORE INSERT ON measure_tracked_link BEGIN SELECT RAISE(ABORT,'private link error'); END");
    expect(await port.create({ context, request: linkRequest })).toEqual(unavailable);
    expect(await port.resolve!({ context, linkId })).toEqual(error({ code: "unavailable", message: "Tracked link not found" }));
    fixture.handle.exec("DROP TRIGGER reject_link");
    const expected = { ok: true, value: { linkId, url: "https://om.example/l/retry-link", destinationUrl: linkOrigin + "/signup?utm_source=new+source", campaignId: "campaign-actual" } };
    expect(await port.create({ context, request: linkRequest })).toEqual(expected);
    expect(await port.resolve!({ context, linkId })).toEqual(expected);
  });
});

describe("SQLite inbox and attribution port", () => {
  it("rejects an invalid purge context without altering the saved order reference", async () => {
    const fixture = createSqlFixture({});
    const repo = createSqlMeasureRepo(fixture);
    const original = { ...event, orderRef: "order-to-keep" };
    expect(await repo.appendConversion({ source, event: original }))
      .toEqual({ ok: true, value: { eventId: event.eventId, status: "accepted", jobId: "sql-job-1" } });
    expect(await repo.purgeSubject({ context: { ...context, traceId: "" }, subjectId: event.subjectId })).toEqual(invalid);
    const row = fixture.handle.prepare<[string], { event_json: string }>("SELECT event_json FROM measure_conversion_event WHERE event_id=?").get(event.eventId);
    expect(JSON.parse(row!.event_json)).toEqual(original);
  });

  it("rejects invalid snapshot context and payload without reserving the snapshot ID", async () => {
    const fixture = createSqlFixture({});
    const repo = createSqlMeasureRepo(fixture);
    expect(await repo.appendSnapshot({ context: { ...context, traceId: "" }, snapshot })).toEqual(invalid);
    expect(await repo.appendSnapshot({ context, snapshot: { ...snapshot, retrievedAt: -1 } })).toEqual(invalid);
    expect(await repo.appendSnapshot({ context, snapshot })).toEqual({ ok: true, value: snapshot });
  });

  it("rejects malformed attribution reads before returning or fabricating a watermark", async () => {
    const repo = createSqlMeasureRepo(createSqlFixture({}));
    expect(await repo.readAttribution!({ context: { ...context, traceId: "" }, query })).toEqual(invalid);
    expect(await repo.readAttribution!({ context, query: { ...query, window: { start: 200, end: 100 } } })).toEqual(invalid);
    expect(await repo.readAttribution!({ context, query })).toEqual({
      ok: true, value: { conversions: 0, watermark: query.window.start, modelVersion: query.attributionModel },
    });
  });

  it("observes scoped inbox, snapshot, attribution and purge effects with the caller's trace", async () => {
    const fixture = createSqlFixture({});
    const entries: ObserverEvent[] = [];
    const repo = createSqlMeasureRepo(fixture, { observer: { observe: entry => entries.push(entry) } });
    const original = { ...event, orderRef: "order-to-purge" };
    const result = { resultId: "observed-result", eventId: event.eventId, modelVersion: query.attributionModel, accountId: query.accountId, campaignId: "campaign-1" };
    expect(await repo.appendConversion({ source, event: original }))
      .toEqual({ ok: true, value: { eventId: event.eventId, status: "accepted", jobId: "sql-job-1" } });
    expect(await repo.appendSnapshot({ context, snapshot })).toEqual({ ok: true, value: snapshot });
    expect(await repo.appendAttribution!({ context, sourceId: source.sourceId, result })).toEqual({ ok: true, value: result });
    expect(await repo.readAttribution!({ context, query })).toEqual({
      ok: true, value: { conversions: 1, watermark: event.occurredAt, modelVersion: query.attributionModel },
    });
    expect(await repo.purgeSubject({ context, subjectId: event.subjectId })).toEqual({ ok: true, value: undefined });
    const trace = { correlationId: context.correlationId, traceId: context.traceId, runId: undefined, outcome: "succeeded" };
    expect(entries).toEqual([
      { ...trace, operation: "measure.sql.appendConversion" },
      { ...trace, operation: "measure.sql.appendSnapshot" },
      { ...trace, operation: "measure.sql.appendAttribution" },
      { ...trace, operation: "measure.sql.readAttribution" },
      { ...trace, operation: "measure.sql.purgeSubject" },
    ]);
  });

  it("cancels queued inbox work before opening a conversion after the SQL queue drains", async () => {
    const fixture = createSqlFixture({});
    const queued = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const hold = fixture.database.transaction({ async work() {
      queued.resolve();
      await release.promise;
    } });
    await queued.promise;
    const controller = new AbortController();
    const repo = createSqlMeasureRepo(fixture);
    const pending = repo.appendConversion({ source, event }, { signal: controller.signal });
    controller.abort();
    release.resolve();
    await hold;
    expect(await pending).toEqual(error({ code: "cancelled", message: "Conversion transaction cancelled" }));
    expect(await repo.appendConversion({ source, event })).toEqual({ ok: true, value: { eventId: event.eventId, status: "accepted", jobId: "sql-job-1" } });
  });

  it("rejects a corrupted job ID on duplicate and returns the original receipt once repaired", async () => {
    const fixture = createSqlFixture({});
    const repo = createSqlMeasureRepo(fixture);
    const args = { source, event };
    expect(await repo.appendConversion(args)).toEqual({ ok: true, value: { eventId: event.eventId, status: "accepted", jobId: "sql-job-1" } });
    const replace = fixture.handle.prepare("UPDATE measure_conversion_event SET job_id=? WHERE event_id=?");
    replace.run("", event.eventId);
    expect(await repo.appendConversion(args)).toEqual(invalid);
    replace.run("sql-job-1", event.eventId);
    expect(await repo.appendConversion(args)).toEqual({ ok: true, value: { eventId: event.eventId, status: "duplicate", jobId: "sql-job-1" } });
  });

  it("preserves existing attribution when a retry changes its account or campaign", async () => {
    const fixture = createSqlFixture({});
    const repo = createSqlMeasureRepo(fixture);
    expect(await repo.appendConversion({ source, event })).toEqual({ ok: true, value: { eventId: event.eventId, status: "accepted", jobId: "sql-job-1" } });
    const result = { resultId: "attribution-immutable", eventId: event.eventId, modelVersion: query.attributionModel, accountId: query.accountId, campaignId: "campaign-1" };
    const args = { context, sourceId: source.sourceId, result };
    expect(await repo.appendAttribution!(args)).toEqual({ ok: true, value: result });
    for (const change of [{ campaignId: "other-campaign" }, { accountId: "other-account" }]) {
      expect(await repo.appendAttribution!({ ...args, result: { ...result, ...change } }))
        .toEqual(error({ code: "conflict", message: "Attribution is immutable for a declared model" }));
    }
    expect(await repo.appendAttribution!(args)).toEqual({ ok: true, value: result });
  });

  it("rolls back an outbox write when a live conversion is cancelled before inbox insert", async () => {
    const fixture = createSqlFixture({});
    const controller = new AbortController();
    const reachedOutbox = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const jobs: MeasureTransactionalJobPort = {
      async enqueue(args, options) {
        const result = await fixture.jobs.enqueue(args, options);
        if (result.ok && options?.signal === controller.signal) {
          reachedOutbox.resolve();
          await release.promise;
        }
        return result;
      },
    };
    const repo = createSqlMeasureRepo({ ...fixture, jobs });
    const pending = repo.appendConversion({ source, event }, { signal: controller.signal });
    await reachedOutbox.promise;
    controller.abort();
    release.resolve();
    expect(await pending).toEqual(error({ code: "cancelled", message: "Conversion transaction cancelled" }));
    expect(fixture.handle.prepare("SELECT job_id FROM fixture_jobs WHERE event_id=?").get(event.eventId)).toBeUndefined();
    expect(await repo.appendConversion({ source, event })).toEqual({ ok: true, value: { eventId: event.eventId, status: "accepted", jobId: "sql-job-2" } });
    expect(await repo.appendConversion({ source, event })).toEqual({ ok: true, value: { eventId: event.eventId, status: "duplicate", jobId: "sql-job-2" } });
  });

  it("refuses reused attribution result identity across two committed events", async () => {
    const fixture = createSqlFixture({});
    const repo = createSqlMeasureRepo(fixture);
    const second = { ...event, eventId: "signup-2", subjectId: "subject-2" };
    expect(await repo.appendConversion({ source, event })).toEqual({ ok: true, value: { eventId: event.eventId, status: "accepted", jobId: "sql-job-1" } });
    expect(await repo.appendConversion({ source, event: second })).toEqual({ ok: true, value: { eventId: second.eventId, status: "accepted", jobId: "sql-job-2" } });
    const result = { resultId: "attribution-1", eventId: event.eventId, modelVersion: query.attributionModel, accountId: query.accountId, campaignId: "campaign-1" };
    expect(await repo.appendAttribution!({ context, sourceId: source.sourceId, result })).toEqual({ ok: true, value: result });
    expect(await repo.appendAttribution!({ context, sourceId: source.sourceId, result: { ...result, eventId: second.eventId } }))
      .toEqual(error({ code: "conflict", message: "Attribution result ID already binds another event or model" }));
    expect(await repo.readAttribution!({ context, query })).toEqual({ ok: true, value: { conversions: 1, modelVersion: query.attributionModel, watermark: event.occurredAt } });
  });

  it("rejects attribution for an uncommitted event and accepts it after the inbox commits", async () => {
    const fixture = createSqlFixture({});
    const repo = createSqlMeasureRepo(fixture);
    const result = { resultId: "attribution-missing", eventId: event.eventId, modelVersion: query.attributionModel, accountId: query.accountId, campaignId: "campaign-1" };
    const args = { context, sourceId: source.sourceId, result };
    expect(await repo.appendAttribution!(args)).toEqual(error({ code: "invalid_input", message: "Attribution requires a verified conversion" }));
    expect(await repo.appendConversion({ source, event })).toEqual({ ok: true, value: { eventId: event.eventId, status: "accepted", jobId: "sql-job-1" } });
    expect(await repo.appendAttribution!(args)).toEqual({ ok: true, value: result });
  });

  it("refuses a snapshot restatement until its scoped parent is committed", async () => {
    const fixture = createSqlFixture({});
    const repo = createSqlMeasureRepo(fixture);
    const restatement = { ...snapshot, snapshotId: "restatement", restatementOf: snapshot.snapshotId, retrievedAt: snapshot.retrievedAt + 1 };
    const args = { context, snapshot: restatement };
    expect(await repo.appendSnapshot(args)).toEqual(error({ code: "invalid_input", message: "Restatement parent is missing" }));
    expect(await repo.appendSnapshot({ context: foreignContext, snapshot })).toEqual({ ok: true, value: snapshot });
    expect(await repo.appendSnapshot(args)).toEqual(error({ code: "invalid_input", message: "Restatement parent is missing" }));
    expect(await repo.appendSnapshot({ context, snapshot })).toEqual({ ok: true, value: snapshot });
    expect(await repo.appendSnapshot(args)).toEqual({ ok: true, value: restatement });
  });
});
