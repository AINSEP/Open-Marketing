import { afterEach, describe, expect, it } from "vitest";
import { createFakeClock } from "@open-marketing/om-clock";
import { createMemoryOutboxStore, createOutbox, createSqlOutboxStore } from "../index.js";
import type { EnqueueRequest, OutboxEvent, OutboxPorts, RetryPolicy, TransportResult } from "../index.js";
import { context, idsFixture, policy } from "./fixtures.js";
import { sqliteFixture } from "./sql-fixture.js";

const request = { tenantId: "tenant-a", idempotencyKey: "payment-a", requestDigest: "invoice-42-v1",
    operation: "record-payment", payload: '{"amount":42}', context };
const id = "job00001";
const fenceKey = { id, tenantId: request.tenantId };
const success = { kind: "success" } as const;
const transient = { kind: "failure", classification: "transient" } as const;
const closes: (() => void)[] = [];

function sqlStore() {
    const fixture = sqliteFixture({});
    closes.push(fixture.close);
    return { native: fixture.native, store: createSqlOutboxStore({ database: fixture.database }) };
}

afterEach(() => {
    for (const close of closes.splice(0)) close();
});

function setup(input: {
    store?: OutboxPorts["store"];
    initial?: number;
    retryPolicy?: RetryPolicy;
    authorize?: OutboxPorts["authorize"];
    dispatchClaim?: OutboxPorts["dispatchClaim"];
    generateId?: OutboxPorts["generateId"];
    observe?: OutboxPorts["observe"];
    idempotent?: boolean;
    reply?: (input: { accept(): void }) => Promise<TransportResult>;
} = {}) {
    const clock = createFakeClock({ initial: input.initial ?? 0 });
    const store = input.store ?? createMemoryOutboxStore({});
    const ids = idsFixture({ prefix: "job" });
    const received: EnqueueRequest[] = [];
    const payments: { key: string; amount: number }[] = [];
    const outbox = createOutbox({ inputPolicy: input.retryPolicy ?? policy, ports: {
        clock, store, generateId: input.generateId ?? (() => ids.next({})),
        authorize: input.authorize ?? (async claimed => claimed.tenantId === request.tenantId && claimed.operation === request.operation),
        dispatchClaim: input.dispatchClaim, observe: input.observe,
        transport: { idempotent: input.idempotent ?? false, async dispatch(envelope) {
            if (envelope.tenantId !== request.tenantId || envelope.idempotencyKey !== request.idempotencyKey
                || envelope.requestDigest !== request.requestDigest || envelope.operation !== request.operation
                || envelope.payload !== request.payload || envelope.context?.traceId !== context.traceId) {
                throw new Error("Unexpected payment envelope");
            }
            received.push(structuredClone(envelope));
            function accept(): void {
                if (input.idempotent && payments.some(payment => payment.key === envelope.idempotencyKey)) return;
                payments.push({ key: envelope.idempotencyKey, amount: JSON.parse(envelope.payload).amount });
            }
            if (input.reply) return input.reply({ accept });
            accept();
            return success;
        } },
    } });
    return { clock, outbox, payments, received };
}

const acceptedPayment = { key: request.idempotencyKey, amount: 42 };
const succeeded = { kind: "completed", state: "succeeded", jobId: id };
const retried = { kind: "completed", state: "retry", jobId: id };

describe("outbox enqueue contract", () => {
    it("O01 refuses an invalid retry policy at construction", () => {
        expect(() => setup({ retryPolicy: { ...policy, maxAttempts: 0 } })).toThrow(RangeError);
    });

    it("O02 uses the injected clock for both timestamps on an immediate job", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox } = setup({ store, initial: 17 });
        const expected = { ...request, id, state: "pending", attempts: 0, availableAt: 17, createdAt: 17,
            leaseToken: null, leaseExpiresAt: null };
        expect(await outbox.enqueue(request)).toEqual({ kind: "inserted", job: expected });
        expect(await store.get(fenceKey)).toEqual(expected);
    });

    it("O03 keeps the first envelope and schedule across an exact duplicate and a conflict", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox, clock } = setup({ store });
        const first = await outbox.enqueue({ ...request, availableAt: 20 });
        const original = { ...request, id, state: "pending", attempts: 0, availableAt: 20, createdAt: 0,
            leaseToken: null, leaseExpiresAt: null };
        expect(first).toEqual({ kind: "inserted", job: original });
        clock.advance({ milliseconds: 3 });
        expect(await outbox.enqueue({ ...request, context: { ...context, traceId: "duplicate-trace" }, availableAt: 99 }))
            .toEqual({ kind: "existing", job: original });
        expect(await outbox.enqueue({ ...request, payload: '{"amount":99}' })).toEqual({ kind: "conflict" });
        expect(store.snapshot({})).toEqual([original]);
    });

    it("O04 rejects malformed and oversized requests before persisting an envelope", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox } = setup({ store });
        for (const bad of [{ tenantId: " " }, { operation: "x".repeat(257) }, { payload: "x".repeat(262145) }]) {
            await expect(outbox.enqueue({ ...request, ...bad })).rejects.toThrow("Invalid or oversized outbox request");
        }
        expect(store.snapshot({})).toEqual([]);
    });

    it("O05 rejects invalid timing even for an already-bound key", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox } = setup({ store });
        await outbox.enqueue({ ...request, availableAt: 35 });
        await expect(outbox.enqueue({ ...request, availableAt: -1 })).rejects.toThrow("Invalid job timing");
        expect((await store.get(fenceKey))?.availableAt).toBe(35);
    });

    it("O06 rejects a blank generated job ID before writing", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox } = setup({ store, generateId: () => "  " });
        await expect(outbox.enqueue(request)).rejects.toThrow("Empty outbox ID");
        expect(store.snapshot({})).toEqual([]);
    });
});

describe("outbox admission and dispatch fences", () => {
    it("O07a reports an empty queue as idle on repeated polls", async () => {
        const { outbox, payments } = setup();
        expect(await outbox.processOne()).toEqual({ kind: "idle" });
        expect(await outbox.processOne()).toEqual({ kind: "idle" });
        expect(payments).toEqual([]);
    });

    it("O07b preserves pending work when a poll is already aborted", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox, payments } = setup({ store });
        const first = await outbox.enqueue(request);
        expect(await outbox.processOne({ aborted: true })).toEqual({ kind: "aborted" });
        if (first.kind !== "inserted") throw new Error("Expected a pending payment");
        expect(await store.get(fenceKey)).toEqual(first.job);
        expect(payments).toEqual([]);
    });

    it("O07c refuses to calculate a lease beyond the safe epoch range", async () => {
        const { outbox } = setup({ initial: Number.MAX_SAFE_INTEGER - policy.leaseMs + 1 });
        await expect(outbox.processOne()).rejects.toThrow("Outbox lease exceeds epoch range");
    });

    it("O07d rejects a blank lease token without consuming an attempt", async () => {
        const store = createMemoryOutboxStore({});
        const values = [id, "  "];
        const { outbox } = setup({ store, generateId: () => values.shift() ?? "unexpected" });
        await outbox.enqueue(request);
        await expect(outbox.processOne()).rejects.toThrow("Empty outbox lease token");
        expect((await store.get(fenceKey))?.attempts).toBe(0);
    });

    it("O08 reschedules without authorizing when cancellation arrives during claim", async () => {
        const store = createMemoryOutboxStore({});
        const controller = new AbortController();
        const { outbox, payments } = setup({ store: { ...store, async claim(input) {
            const result = await store.claim(input);
            controller.abort();
            return result;
        } }, authorize: async () => false });
        await outbox.enqueue(request);
        expect(await outbox.processOne(controller.signal)).toEqual(retried);
        const saved = await store.get(fenceKey);
        expect({ state: saved?.state, availableAt: saved?.availableAt }).toEqual({ state: "retry", availableAt: 10 });
        expect(payments).toEqual([]);
    });

    it("O09 persists denial when authority is withdrawn after enqueue", async () => {
        const store = createMemoryOutboxStore({});
        const permissions = new Set([request.tenantId]);
        const { outbox, payments } = setup({ store, authorize: async claimed => permissions.has(claimed.tenantId) });
        await outbox.enqueue(request);
        permissions.delete(request.tenantId);
        expect(await outbox.processOne()).toEqual({ kind: "completed", state: "denied", jobId: id });
        expect((await store.get(fenceKey))?.state).toBe("denied");
        expect(payments).toEqual([]);
    });

    it("O10 retries an authorization outage at the computed time and delivers when authorized", async () => {
        const store = createMemoryOutboxStore({});
        let available = false;
        const { clock, outbox, payments } = setup({ store, async authorize(claimed) {
            if (!available) throw new Error("Permission service unavailable");
            return claimed.operation === request.operation;
        } });
        await outbox.enqueue(request);
        expect(await outbox.processOne()).toEqual(retried);
        const saved = await store.get(fenceKey);
        expect({ next: saved?.availableAt, attempts: saved?.attempts, effects: payments }).toEqual({ next: 10, attempts: 1, effects: [] });
        available = true;
        clock.advance({ milliseconds: 10 });
        expect(await outbox.processOne()).toEqual(succeeded);
        expect(payments).toEqual([acceptedPayment]);
    });

    it("O11 reschedules a job aborted during authorization before recording dispatch", async () => {
        const { store, native } = sqlStore();
        const controller = new AbortController();
        const auth = Promise.withResolvers<boolean>();
        const entered = Promise.withResolvers<void>();
        const { outbox, clock, payments } = setup({ store, async authorize() {
            entered.resolve();
            return auth.promise;
        } });
        await outbox.enqueue(request);
        const first = outbox.processOne(controller.signal);
        await entered.promise;
        controller.abort();
        auth.resolve(true);
        expect(await first).toEqual(retried);
        expect(payments).toEqual([]);
        expect(native.prepare("SELECT event_type, state FROM job_attempt WHERE job_id = ? ORDER BY sequence").all(id)).toEqual([
            { event_type: "enqueue", state: "pending" },
            { event_type: "claim", state: "leased" },
            { event_type: "complete", state: "retry" },
        ]);
        clock.advance({ milliseconds: 10 });
        expect(await outbox.processOne()).toEqual(succeeded);
        expect(payments).toEqual([acceptedPayment]);
    });

    it("O12a delivers the original payment and fence despite authorization editing its copy", async () => {
        const { outbox, received } = setup({ async authorize(claimed) {
            Object.assign(claimed, { leaseToken: "different-lease", payload: '{"amount":999}' });
            return claimed.tenantId === request.tenantId;
        } });
        await outbox.enqueue(request);
        expect(await outbox.processOne()).toEqual(succeeded);
        expect(received).toEqual([request]);
    });

    it("O12b delivers the original payment when the declining claim owner edits its copy", async () => {
        const { outbox, received } = setup({ async dispatchClaim({ job }) {
            Object.assign(job, { leaseToken: "different-lease", payload: '{"amount":999}' });
            return null;
        } });
        await outbox.enqueue(request);
        expect(await outbox.processOne()).toEqual(succeeded);
        expect(received).toEqual([request]);
    });

    it("O13a returns an owner's settled result without a second destination effect", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox, received } = setup({ store, async dispatchClaim({ job }) {
            const fence = { id: job.id, tenantId: job.tenantId, token: job.leaseToken!, now: 0 };
            if (!await store.beginDispatch(fence)) throw new Error("Expected live owner fence");
            if (!await store.complete(fence, { state: "denied" })) throw new Error("Expected owner to settle the denial");
            return { kind: "completed", jobId: job.id, state: "denied" };
        } });
        await outbox.enqueue(request);
        expect(await outbox.processOne()).toEqual({ kind: "completed", state: "denied", jobId: id });
        expect((await store.get(fenceKey))?.state).toBe("denied");
        expect(received).toEqual([]);
    });

    it("O13b propagates claim-owner failure without sending the payment", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox, payments } = setup({ store, async dispatchClaim() { throw new Error("Owner outcome unavailable"); } });
        await outbox.enqueue(request);
        await expect(outbox.processOne()).rejects.toThrow("Owner outcome unavailable");
        expect((await store.get(fenceKey))?.state).toBe("leased");
        expect(payments).toEqual([]);
    });

    it("O14a skips external delivery after the store rejects a revoked fence", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox, payments } = setup({ store, async authorize(claimed) {
            await store.cancel({ id: claimed.id, tenantId: claimed.tenantId, now: 0 });
            return true;
        } });
        await outbox.enqueue(request);
        expect(await outbox.processOne()).toEqual({ kind: "stale" });
        expect((await store.get(fenceKey))?.state).toBe("reconcile");
        expect(payments).toEqual([]);
    });

    it("O14b skips external delivery when an accepted fence returns at exact expiry", async () => {
        const store = createMemoryOutboxStore({});
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const { outbox, payments, clock } = setup({ store: { ...store, async beginDispatch(fence) {
            const result = await store.beginDispatch(fence);
            entered.resolve();
            await release.promise;
            return result;
        } } });
        await outbox.enqueue(request);
        const running = outbox.processOne();
        await entered.promise;
        clock.advance({ milliseconds: policy.leaseMs });
        release.resolve();
        expect(await running).toEqual({ kind: "stale" });
        expect(payments).toEqual([]);
    });

    it("O15 reschedules without delivery when cancellation follows dispatch admission", async () => {
        const store = createMemoryOutboxStore({});
        const controller = new AbortController();
        const { outbox, payments } = setup({ store: { ...store, async beginDispatch(fence) {
            const result = await store.beginDispatch(fence);
            controller.abort();
            return result;
        } } });
        await outbox.enqueue(request);
        expect(await outbox.processOne(controller.signal)).toEqual(retried);
        expect((await store.get(fenceKey))?.availableAt).toBe(10);
        expect(payments).toEqual([]);
    });
});

describe("outbox delivery and recovery", () => {
    it("O16 keeps exactly one effect during durable duplicate enqueue and a competing poll", async () => {
        const { store } = sqlStore();
        const entered = Promise.withResolvers<void>();
        const result = Promise.withResolvers<TransportResult>();
        let firstDelivery = true;
        const { outbox, payments } = setup({ store, reply: async ({ accept }) => {
            accept();
            if (!firstDelivery) return success;
            firstDelivery = false;
            entered.resolve();
            return result.promise;
        } });
        await outbox.enqueue(request);
        const running = outbox.processOne();
        await entered.promise;
        const snapshot = await store.get(fenceKey);
        expect(snapshot?.state).toBe("dispatching");
        expect(await outbox.enqueue({ ...request, availableAt: 99 })).toEqual({ kind: "existing", job: snapshot });
        expect(await outbox.processOne()).toEqual({ kind: "idle" });
        result.resolve(success);
        expect(await running).toEqual(succeeded);
        expect((await store.get(fenceKey))?.attempts).toBe(1);
        expect(payments).toEqual([acceptedPayment]);
    });

    it("O17 recovers a late successful effect to reconciliation without replay", async () => {
        const store = createMemoryOutboxStore({});
        const entered = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<TransportResult>();
        const { outbox, clock, payments } = setup({ store, reply: async ({ accept }) => {
            accept();
            entered.resolve();
            return finish.promise;
        } });
        await outbox.enqueue(request);
        const running = outbox.processOne();
        await entered.promise;
        clock.advance({ milliseconds: policy.leaseMs });
        finish.resolve(success);
        expect(await running).toEqual({ kind: "stale" });
        expect(await outbox.processOne()).toEqual({ kind: "idle" });
        expect((await store.get(fenceKey))?.state).toBe("reconcile");
        expect(payments).toEqual([acceptedPayment]);
    });

    it("O18 surfaces a lost completion acknowledgement and never repeats the accepted effect", async () => {
        const store = createMemoryOutboxStore({});
        const failure = new Error("Completion storage offline");
        const { outbox, clock, payments } = setup({ store: { ...store, async complete() { throw failure; } } });
        await outbox.enqueue(request);
        await expect(outbox.processOne()).rejects.toBe(failure);
        expect((await store.get(fenceKey))?.state).toBe("dispatching");
        clock.advance({ milliseconds: policy.leaseMs });
        expect(await outbox.processOne()).toEqual({ kind: "idle" });
        expect((await store.get(fenceKey))?.state).toBe("reconcile");
        expect(payments).toEqual([acceptedPayment]);
    });

    it("O19 charges completed attempts, applies exact backoff and stops at the cap", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox, clock, payments } = setup({ store, reply: async () => transient });
        await outbox.enqueue(request);
        for (const row of [{ attempt: 1, timestamp: 10, wait: 10 }, { attempt: 2, timestamp: 30, wait: 20 }]) {
            expect(await outbox.processOne()).toEqual(retried);
            const saved = await store.get(fenceKey);
            expect({ attempts: saved?.attempts, next: saved?.availableAt }).toEqual({ attempts: row.attempt, next: row.timestamp });
            clock.advance({ milliseconds: row.wait - 1 });
            expect(await outbox.processOne()).toEqual({ kind: "idle" });
            clock.advance({ milliseconds: 1 });
        }
        expect(await outbox.processOne()).toEqual({ kind: "completed", state: "failed", jobId: id });
        expect((await store.get(fenceKey))?.attempts).toBe(3);
        expect(await outbox.processOne()).toEqual({ kind: "idle" });
        expect(payments).toEqual([]);
    });

    it("O20 persists terminal failure for a permanent rejection", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox, clock, payments } = setup({ store, reply: async () => ({ kind: "failure", classification: "permanent" }) });
        await outbox.enqueue(request);
        expect(await outbox.processOne()).toEqual({ kind: "completed", state: "failed", jobId: id });
        clock.advance({ milliseconds: 100 });
        expect(await outbox.processOne()).toEqual({ kind: "idle" });
        expect((await store.get(fenceKey))?.attempts).toBe(1);
        expect(payments).toEqual([]);
    });

    it("O21a reconciles an accepted non-idempotent effect after a destination timeout", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox, clock, payments } = setup({ store, reply: async ({ accept }) => {
            accept();
            throw new DOMException("Provider deadline reached after accepting payment", "TimeoutError");
        } });
        await outbox.enqueue(request);
        expect(await outbox.processOne()).toEqual({ kind: "completed", state: "reconcile", jobId: id });
        clock.advance({ milliseconds: 100 });
        expect(await outbox.processOne()).toEqual({ kind: "idle" });
        expect((await store.get(fenceKey))?.state).toBe("reconcile");
        expect(payments).toEqual([acceptedPayment]);
    });

    it("O21b reconciles a malformed non-idempotent transport result", async () => {
        const store = createMemoryOutboxStore({});
        const { outbox, payments } = setup({ store, reply: async ({ accept }) => {
            accept();
            return { kind: "completed", state: "succeeded" } as unknown as TransportResult;
        } });
        await outbox.enqueue(request);
        expect(await outbox.processOne()).toEqual({ kind: "completed", state: "reconcile", jobId: id });
        expect((await store.get(fenceKey))?.state).toBe("reconcile");
        expect(payments).toEqual([acceptedPayment]);
    });

    it("O22 repeats the exact envelope while destination deduplication applies one effect", async () => {
        let lost = true;
        const { outbox, clock, payments, received } = setup({ idempotent: true, reply: async ({ accept }) => {
            accept();
            if (lost) {
                lost = false;
                throw new Error("Acceptance response lost");
            }
            return success;
        } });
        await outbox.enqueue(request);
        expect(await outbox.processOne()).toEqual(retried);
        clock.advance({ milliseconds: 10 });
        expect(await outbox.processOne()).toEqual(succeeded);
        expect(await outbox.processOne()).toEqual({ kind: "idle" });
        expect(received).toEqual([request, request]);
        expect(payments).toEqual([acceptedPayment]);
    });

    it("O23 delivers despite observer exceptions and exposes only exact transition events", async () => {
        const store = createMemoryOutboxStore({});
        const events: OutboxEvent[] = [];
        const { outbox, payments } = setup({ store, observe(event) {
            events.push(event);
            throw new Error("Telemetry offline");
        } });
        await outbox.enqueue(request);
        expect(await outbox.processOne()).toEqual(succeeded);
        expect((await store.get(fenceKey))?.state).toBe("succeeded");
        expect(payments).toEqual([acceptedPayment]);
        expect(events).toEqual([
            { operation: "enqueue", outcome: "inserted" },
            { operation: "recovery", outcome: "none" },
            { operation: "claim", outcome: "claimed" },
            { operation: "authorization", outcome: "allowed" },
            { operation: "dispatch", outcome: "success" },
            { operation: "complete", outcome: "succeeded" },
        ]);
    });
});
