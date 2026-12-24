import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import type { ObserverEvent } from "@open-marketing/contracts";
import { createFakeClock } from "@open-marketing/om-clock";
import {
  createConversionDispatcher, createMemoryConversionVerification, createMemoryMeasurementShareability,
  createSqlConversionDeliveryState, createSqlMeasureAudit, createSqlMeasurementGrant,
} from "../index.js";
import type { ConversionDeliveryOutcome, ConversionDeliveryPort, ConversionDeliveryStatePort, MeasureGrant } from "../index.js";
import { deliveryIdentity } from "../src/delivery/input.js";
import { consent, context, createIdentifiers, createIds, event, grant, resolvedEvent, scope, serviceContext } from "./fixtures.js";
import { createSqlFixture } from "./sql-fixture.js";

const input = { context: serviceContext, event, grant, deliveryId: "worker-delivery" };
const read = { context: serviceContext, deliveryId: input.deliveryId };
const receipt = "provider-receipt";
const accepted = { accepted: true, processed: null, attributed: null, observedAt: 300 };
const processed = { accepted: true, processed: true, attributed: null, observedAt: 301 };
const settled = { status: "delivered", receiptId: receipt, diagnostics: accepted } as const;
const refreshed = { status: "delivered", receiptId: receipt, diagnostics: processed } as const;

function fault({ code, message }: { code: "conflict" | "invalid_input" | "forbidden" | "unavailable"; message: string }) {
  return { ok: false as const, error: { code, message, retryable: false } };
}
const thrown = fault({ code: "unavailable", message: "Measurement boundary failed" });
const boundaryFailure = { ...thrown, error: { ...thrown.error, cause: "Error" } };
const invalidBoundary = fault({ code: "invalid_input", message: "Boundary validation failed" });

function deliverMatches(args: Parameters<ConversionDeliveryPort["deliver"]>[0]) {
  return isDeepStrictEqual(args, { ...input, event: resolvedEvent });
}

function createProvider() {
  const evidence = new Map<string, ConversionDeliveryOutcome>();
  const readbackEvidence: Array<{ deliveryId: string; receiptId: string | undefined }> = [];
  let readbackAvailable = true;
  const delivery: ConversionDeliveryPort = {
    async deliver(args) {
      if (!deliverMatches(args)) return fault({ code: "forbidden", message: "Provider event binding mismatch" });
      evidence.set(input.deliveryId, settled);
      return { ok: true, value: settled };
    },
    async reconcile(args) {
      const eventMatches = isDeepStrictEqual(args.event, event) || isDeepStrictEqual(args.event, resolvedEvent);
      const binding = { context: args.context, grant: args.grant, deliveryId: args.deliveryId };
      if (!eventMatches || !isDeepStrictEqual(binding, readbackBinding) || evidence.get(args.deliveryId) !== settled) {
        return fault({ code: "forbidden", message: "Provider readback binding mismatch" });
      }
      if (args.receiptId !== undefined && args.receiptId !== receipt) return fault({ code: "conflict", message: "Provider receipt mismatch" });
      readbackEvidence.push({ deliveryId: args.deliveryId, receiptId: args.receiptId });
      if (!readbackAvailable) return fault({ code: "unavailable", message: "Provider readback unavailable" });
      return { ok: true, value: { status: "delivered", diagnostics: processed } };
    },
  };
  return {
    delivery, evidence, readbackEvidence,
    setReadbackAvailable({ available }: { available: boolean }) { readbackAvailable = available; },
  };
}
const readbackBinding = { ...read, grant };

async function worker({ currentGrant = grant }: { currentGrant?: MeasureGrant } = {}) {
  const fixture = createSqlFixture({});
  const clock = createFakeClock({ initial: 300 });
  const grants = createSqlMeasurementGrant({ database: fixture.database, clock });
  expect(await grants.grant({ context, grant: currentGrant })).toEqual({ ok: true, value: currentGrant });
  const ledger = createSqlConversionDeliveryState(fixture);
  const audit = createSqlMeasureAudit({ database: fixture.database, clock, ids: createIds({ prefix: "audit" }) });
  const policy = createMemoryMeasurementShareability({ clock, evidence: [consent] });
  const provider = createProvider();
  const dependencies = {
    identifiers: createIdentifiers({}), ledger, grants, audit, policy, clock, delivery: provider.delivery,
    verification: createMemoryConversionVerification({ events: [{ scope, event }] }),
    runtimeMode: "production-server" as const, payloadSchema: "om.conversion",
  };
  return { fixture, clock, grants, ledger, provider, dependencies, dispatcher: createConversionDispatcher(dependencies) };
}

function savedRecord({ status, recordedAt }: { status: "dispatching" | "delivered"; recordedAt: number }) {
  const base = { deliveryId: input.deliveryId, subjectId: event.subjectId, eventId: event.eventId, identity: deliveryIdentity({ input }), recordedAt };
  return status === "dispatching" ? { ...base, status } : { ...base, status, receiptId: receipt, diagnostics: accepted };
}

function waitForAbort({ signal }: { signal: AbortSignal }) {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
}

describe("conversion dispatcher with durable SQLite evidence", () => {
  it("rejects invalid receipt-readback input before loading ledger evidence", async () => {
    const f = await worker();
    f.fixture.handle.exec("DROP TABLE measure_conversion_delivery");
    expect(await f.dispatcher.reconcile({ ...input, deliveryId: "" })).toEqual(invalidBoundary);
  });

  it("refuses receipt readback in local runtime even with a saved receipt", async () => {
    const f = await worker();
    expect(await f.dispatcher.dispatch(input)).toEqual({ ok: true, value: settled });
    const local = createConversionDispatcher({ ...f.dependencies, runtimeMode: "local-sandbox" });
    expect(await local.reconcile(input))
      .toEqual(fault({ code: "forbidden", message: "Production conversion readback requires the always-on server" }));
    expect(f.provider.readbackEvidence).toEqual([]);
  });

  it("returns the ledger read failure and refreshes the saved receipt on retry", async () => {
    const f = await worker();
    expect(await f.dispatcher.dispatch(input)).toEqual({ ok: true, value: settled });
    f.fixture.handle.exec("ALTER TABLE measure_conversion_delivery RENAME TO saved_delivery");
    expect(await f.dispatcher.reconcile(input)).toEqual(boundaryFailure);
    f.fixture.handle.exec("ALTER TABLE saved_delivery RENAME TO measure_conversion_delivery");
    expect(await f.dispatcher.reconcile(input)).toEqual({ ok: true, value: refreshed });
  });

  it("returns durable uncertainty when readback finds an interrupted claim", async () => {
    const f = await worker();
    const record = savedRecord({ status: "dispatching", recordedAt: 300 });
    expect(await f.ledger.begin({ context: serviceContext, record })).toEqual({ ok: true, value: { acquired: true, record } });
    expect(await f.dispatcher.reconcile(input)).toEqual({ ok: true, value: { status: "unknown", diagnostics: undefined } });
  });

  it("retains the original receipt after an unavailable provider readback and merges its successful retry", async () => {
    const f = await worker();
    expect(await f.dispatcher.dispatch(input)).toEqual({ ok: true, value: settled });
    f.provider.setReadbackAvailable({ available: false });
    expect(await f.dispatcher.reconcile(input)).toEqual({ ok: true, value: settled });
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: savedRecord({ status: "delivered", recordedAt: 300 }) });
    f.provider.setReadbackAvailable({ available: true });
    expect(await f.dispatcher.reconcile(input)).toEqual({ ok: true, value: refreshed });
  });

  it("returns a failed receipt refresh append while retaining the original durable receipt", async () => {
    const f = await worker();
    expect(await f.dispatcher.dispatch(input)).toEqual({ ok: true, value: settled });
    f.fixture.handle.exec("CREATE TRIGGER reject_refresh BEFORE INSERT ON measure_conversion_delivery WHEN NEW.version=3 BEGIN SELECT RAISE(ABORT,'private refresh error'); END");
    expect(await f.dispatcher.reconcile(input)).toEqual(boundaryFailure);
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: savedRecord({ status: "delivered", recordedAt: 300 }) });
  });

  it("accepts a current grant with the same definitions in a different order", async () => {
    const f = await worker({ currentGrant: { ...grant, definitionIds: [...grant.definitionIds].reverse() } });
    expect(await f.dispatcher.dispatch(input)).toEqual({ ok: true, value: settled });
    expect(f.provider.evidence.get(input.deliveryId)).toEqual(settled);
  });

  it("refuses a grant whose payload schema differs from the running worker schema", async () => {
    const f = await worker();
    const dispatcher = createConversionDispatcher({ ...f.dependencies, payloadSchema: "om.different" });
    expect(await dispatcher.dispatch(input))
      .toEqual(fault({ code: "forbidden", message: "Measurement payload schema is not authorized" }));
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: null });
  });

  it("does not acquire a claim after a typed inbox verification failure", async () => {
    const f = await worker();
    const problem = fault({ code: "unavailable", message: "Inbox quorum unavailable" });
    const verification: typeof f.dependencies.verification = {
      async verify(args, options) {
        const result = await f.dependencies.verification.verify(args, options);
        return result.ok && result.value.verified ? problem : result;
      },
    };
    expect(await createConversionDispatcher({ ...f.dependencies, verification }).dispatch(input)).toEqual(problem);
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: null });
  });

  it("refuses an acquired claim that already contains settled evidence", async () => {
    const f = await worker();
    const ledger: ConversionDeliveryStatePort = {
      ...f.ledger,
      async begin(args, options) {
        const result = await f.ledger.begin(args, options);
        if (!result.ok || !result.value.acquired) return result;
        return { ok: true, value: { acquired: true, record: { ...result.value.record, status: "delivered" } } };
      },
    };
    expect(await createConversionDispatcher({ ...f.dependencies, ledger }).dispatch(input))
      .toEqual(fault({ code: "conflict", message: "Acquired delivery claim is not dispatching" }));
    expect(f.provider.evidence.get(input.deliveryId)).toBeUndefined();
  });

  it("persists a not-sent decision when a deadline expires during final consent", async () => {
    const f = await worker();
    const entered = Promise.withResolvers<void>();
    const paused = Promise.withResolvers<void>();
    const controller = new AbortController();
    const policy: typeof f.dependencies.policy = {
      ...f.dependencies.policy,
      async assess(args) {
        const result = await f.dependencies.policy.assess(args);
        const pendingAudit = f.fixture.handle.prepare("SELECT operation_id FROM measure_egress_audit WHERE outcome='dispatch_pending'").get();
        if (result.ok && result.value.allowed && pendingAudit) {
          entered.resolve();
          await paused.promise;
        }
        return result;
      },
    };
    const dispatch = createConversionDispatcher({ ...f.dependencies, policy }).dispatch(input, { signal: controller.signal });
    await entered.promise;
    await waitForAbort({ signal: AbortSignal.timeout(5) });
    controller.abort(new DOMException("Delivery deadline exceeded", "TimeoutError"));
    paused.resolve();
    expect(await dispatch).toEqual({ ok: true, value: { status: "not_sent", reason: "cancelled" } });
    expect(await f.ledger.read(read)).toEqual({
      ok: true, value: { ...savedRecord({ status: "dispatching", recordedAt: 300 }), status: "not_sent", reason: "cancelled" },
    });
  });

  it("rechecks a grant revoked while the pending audit is in flight", async () => {
    const f = await worker();
    const pending = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const audit: typeof f.dependencies.audit = {
      async record(args, options) {
        const result = await f.dependencies.audit.record(args, options);
        if (result.ok && args.operationId === input.deliveryId && args.outcome === "dispatch_pending") {
          pending.resolve();
          await resume.promise;
        }
        return result;
      },
    };
    const dispatch = createConversionDispatcher({ ...f.dependencies, audit }).dispatch(input);
    await pending.promise;
    const revoked = await f.grants.revoke({ context, grantId: grant.grantId });
    resume.resolve();
    expect(revoked).toEqual({ ok: true, value: { ...grant, revoked: true } });
    expect(await dispatch).toEqual({ ok: true, value: { status: "not_sent", reason: "forbidden" } });
    expect(f.provider.evidence.get(input.deliveryId)).toBeUndefined();
  });

  it("reconciles the original claim after provider success and a failed ledger append", async () => {
    const f = await worker();
    f.fixture.handle.exec("CREATE TRIGGER reject_outcome BEFORE INSERT ON measure_conversion_delivery WHEN NEW.version=2 BEGIN SELECT RAISE(ABORT,'private write error'); END");
    expect(await f.dispatcher.dispatch(input)).toEqual(boundaryFailure);
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: savedRecord({ status: "dispatching", recordedAt: 300 }) });
    f.fixture.handle.exec("DROP TRIGGER reject_outcome");
    expect(await f.dispatcher.dispatch(input)).toEqual({ ok: true, value: { status: "delivered", diagnostics: processed } });
  });

  it("rejects a ledger append response that claims another event was settled", async () => {
    const f = await worker();
    const ledger: ConversionDeliveryStatePort = {
      ...f.ledger,
      async append(args, options) {
        const result = await f.ledger.append(args, options);
        if (!result.ok) return result;
        return { ok: true, value: { ...result.value, eventId: "different-event" } };
      },
    };
    expect(await createConversionDispatcher({ ...f.dependencies, ledger }).dispatch(input))
      .toEqual(fault({ code: "conflict", message: "Delivery outcome evidence mismatch" }));
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: savedRecord({ status: "delivered", recordedAt: 300 }) });
  });

  it("returns final audit failure while a duplicate still observes the committed delivery", async () => {
    const f = await worker();
    f.fixture.handle.exec("CREATE TRIGGER reject_final_audit BEFORE INSERT ON measure_egress_audit WHEN NEW.outcome='dispatch_delivered' BEGIN SELECT RAISE(ABORT,'private audit error'); END");
    expect(await f.dispatcher.dispatch(input)).toEqual(boundaryFailure);
    expect(await f.dispatcher.dispatch(input)).toEqual({ ok: true, value: settled });
  });

  it("preserves dispatcher trace and operation when observing send and receipt readback", async () => {
    const f = await worker();
    const spans: ObserverEvent[] = [];
    const dispatcher = createConversionDispatcher(f.dependencies, { observer: { observe: span => spans.push(span) } });
    expect(await dispatcher.dispatch(input)).toEqual({ ok: true, value: settled });
    expect(await dispatcher.reconcile(input)).toEqual({ ok: true, value: refreshed });
    const trace = { correlationId: serviceContext.correlationId, traceId: serviceContext.traceId, runId: undefined };
    expect(spans).toEqual([
      { ...trace, operation: "measure.dispatchConversion", outcome: "succeeded" },
      { ...trace, operation: "measure.reconcileConversion", outcome: "succeeded" },
    ]);
  });

  it("returns invalid input for a receipt record with a malformed stored identity", async () => {
    const f = await worker();
    expect(await f.dispatcher.dispatch(input)).toEqual({ ok: true, value: settled });
    const ledger: ConversionDeliveryStatePort = {
      ...f.ledger,
      async read(args, options) {
        const result = await f.ledger.read(args, options);
        if (!result.ok || !result.value) return result;
        return { ok: true, value: { ...result.value, identity: "redacted-corruption" } };
      },
    };
    expect(await createConversionDispatcher({ ...f.dependencies, ledger }).reconcile(input)).toEqual(invalidBoundary);
    expect(f.provider.readbackEvidence).toEqual([]);
  });

  it("returns invalid input for a malformed acquired flag before provider delivery", async () => {
    const f = await worker();
    const ledger: ConversionDeliveryStatePort = {
      ...f.ledger,
      async begin(args, options) {
        const result = await f.ledger.begin(args, options);
        if (!result.ok) return result;
        return { ok: true, value: { ...result.value, acquired: "true" as never } };
      },
    };
    expect(await createConversionDispatcher({ ...f.dependencies, ledger }).dispatch(input)).toEqual(invalidBoundary);
    expect(f.provider.evidence.get(input.deliveryId)).toBeUndefined();
  });

  it("returns invalid input for a malformed final ledger outcome while preserving the committed receipt", async () => {
    const f = await worker();
    const ledger: ConversionDeliveryStatePort = {
      ...f.ledger,
      async append(args, options) {
        const result = await f.ledger.append(args, options);
        if (!result.ok) return result;
        return { ok: true, value: { ...result.value, recordedAt: -1 } };
      },
    };
    expect(await createConversionDispatcher({ ...f.dependencies, ledger }).dispatch(input)).toEqual(invalidBoundary);
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: savedRecord({ status: "delivered", recordedAt: 300 }) });
  });

  it("returns invalid input when a scoped verifier returns a non-boolean verdict", async () => {
    const f = await worker();
    const verification: typeof f.dependencies.verification = {
      async verify(args, options) {
        const result = await f.dependencies.verification.verify(args, options);
        return result.ok && result.value.verified ? { ok: true, value: { verified: "yes" as never } } : result;
      },
    };
    expect(await createConversionDispatcher({ ...f.dependencies, verification }).dispatch(input)).toEqual(invalidBoundary);
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: null });
  });

  it("returns missing current authority without a claim and dispatches after the exact grant is restored", async () => {
    const f = await worker();
    f.fixture.handle.prepare("DELETE FROM measure_grant WHERE grant_id=?").run(grant.grantId);
    expect(await f.dispatcher.dispatch(input)).toEqual(fault({ code: "forbidden", message: "Measurement grant not found" }));
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: null });
    expect(await f.grants.grant({ context, grant })).toEqual({ ok: true, value: grant });
    expect(await f.dispatcher.dispatch(input)).toEqual({ ok: true, value: settled });
  });

  it("returns invalid input for a grant port's malformed current snapshot", async () => {
    const f = await worker();
    const grants: typeof f.dependencies.grants = {
      ...f.grants,
      async current(args, options) {
        const result = await f.grants.current(args, options);
        if (!result.ok) return result;
        return { ok: true, value: { ...result.value, expiresAt: -1 } };
      },
    };
    expect(await createConversionDispatcher({ ...f.dependencies, grants }).dispatch(input)).toEqual(invalidBoundary);
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: null });
  });

  it("refuses a current grant misbound to another workspace", async () => {
    const f = await worker();
    const grants: typeof f.dependencies.grants = {
      ...f.grants,
      async current(args, options) {
        const result = await f.grants.current(args, options);
        if (!result.ok) return result;
        return { ok: true, value: { ...result.value, scope: { ...result.value.scope, workspaceId: "foreign" } } };
      },
    };
    expect(await createConversionDispatcher({ ...f.dependencies, grants }).dispatch(input))
      .toEqual(fault({ code: "forbidden", message: "Measurement grant scope mismatch" }));
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: null });
  });

  it("returns an explicit consent lookup failure before claiming delivery", async () => {
    const f = await worker();
    const problem = fault({ code: "unavailable", message: "Consent evidence unavailable" });
    const policy: typeof f.dependencies.policy = {
      ...f.dependencies.policy,
      async assess(args) {
        const result = await f.dependencies.policy.assess(args);
        return result.ok && result.value.allowed ? problem : result;
      },
    };
    expect(await createConversionDispatcher({ ...f.dependencies, policy }).dispatch(input)).toEqual(problem);
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: null });
  });

  it("rejects a malformed consent verdict before claiming delivery", async () => {
    const f = await worker();
    const policy: typeof f.dependencies.policy = {
      ...f.dependencies.policy,
      async assess(args) {
        const result = await f.dependencies.policy.assess(args);
        return result.ok && result.value.allowed ? { ok: true, value: { allowed: "yes" as never } } : result;
      },
    };
    expect(await createConversionDispatcher({ ...f.dependencies, policy }).dispatch(input)).toEqual(invalidBoundary);
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: null });
  });

  it("keeps the original claim when the ledger cannot persist a fresh refusal", async () => {
    const f = await worker();
    const audit: typeof f.dependencies.audit = {
      async record(args, options) {
        const result = await f.dependencies.audit.record(args, options);
        if (result.ok && args.operationId === input.deliveryId && args.outcome === "dispatch_pending") {
          f.dependencies.policy.replace({ evidence: [{ ...consent, withdrawn: true }] });
        }
        return result;
      },
    };
    f.fixture.handle.exec("CREATE TRIGGER reject_refusal BEFORE INSERT ON measure_conversion_delivery WHEN NEW.version=2 BEGIN SELECT RAISE(ABORT,'private refusal error'); END");
    expect(await createConversionDispatcher({ ...f.dependencies, audit }).dispatch(input)).toEqual(boundaryFailure);
    expect(await f.ledger.read(read)).toEqual({ ok: true, value: savedRecord({ status: "dispatching", recordedAt: 300 }) });
  });

  it("settles a timed-out provider send as unknown when no reconciliation is implemented", async () => {
    const f = await worker();
    const entered = Promise.withResolvers<AbortSignal>();
    const controller = new AbortController();
    const delivery: ConversionDeliveryPort = {
      async deliver(args, options) {
        if (!deliverMatches(args) || !options?.signal) return fault({ code: "forbidden", message: "Provider deadline binding mismatch" });
        entered.resolve(options.signal);
        await waitForAbort({ signal: options.signal });
        throw options.signal.reason;
      },
    };
    const dispatcher = createConversionDispatcher({ ...f.dependencies, delivery });
    const pending = dispatcher.dispatch(input, { signal: controller.signal });
    expect(await entered.promise).toBe(controller.signal);
    controller.abort(new DOMException("Provider deadline exceeded", "TimeoutError"));
    const unknown = { ok: true, value: { status: "unknown", diagnostics: undefined } };
    expect(await pending).toEqual(unknown);
    expect(await dispatcher.dispatch(input)).toEqual(unknown);
    expect(await f.ledger.read(read)).toEqual({
      ok: true, value: { ...savedRecord({ status: "dispatching", recordedAt: 300 }), status: "unknown" },
    });
  });

  // Regression: explicit receipt readback refreshes the current grant and consent gate, so a revoked grant keeps the saved receipt local.
  it("keeps a saved receipt local after its grant has been revoked", async () => {
    const f = await worker();
    expect(await f.dispatcher.dispatch(input)).toEqual({ ok: true, value: settled });
    expect(await f.grants.revoke({ context, grantId: grant.grantId })).toEqual({ ok: true, value: { ...grant, revoked: true } });
    await f.dispatcher.reconcile(input);
    expect(f.provider.readbackEvidence).toEqual([]);
  });

  // Regression: explicit receipt readback persists a pending egress audit before reaching the provider.
  it("persists a pending audit for explicit receipt readback", async () => {
    const f = await worker();
    expect(await f.dispatcher.dispatch(input)).toEqual({ ok: true, value: settled });
    expect(await f.dispatcher.reconcile(input)).toEqual({ ok: true, value: refreshed });
    const entries = f.fixture.handle.prepare("SELECT operation_id, outcome FROM measure_egress_audit WHERE outcome='reconcile_pending'").all();
    expect(entries).toEqual([{ operation_id: input.deliveryId, outcome: "reconcile_pending" }]);
  });
});
