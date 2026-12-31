import { Buffer } from "node:buffer";
import { afterEach, describe, expect, it } from "vitest";
import type { Outcome } from "@open-marketing/contracts";
import { createSqlJobRepo, jobTenant } from "../index.js";
import type { ClaimedJob, OutboxEvent, RetryPolicy } from "../index.js";
import { clockFixture, context, idsFixture, job, policy } from "./fixtures.js";
import { sqliteFixture } from "./sql-fixture.js";

const worker = { workerId: "worker-a" };
const tenantId = jobTenant({ context });
const request = { context, job };
const idle = { ok: true, value: null };
const closes: (() => void)[] = [];

function setup(input: { retryPolicy?: RetryPolicy; maxJobs?: number; observe?: (event: OutboxEvent) => void; ids?: string[] } = {}) {
    const fixture = sqliteFixture({});
    closes.push(fixture.close);
    const clock = clockFixture({});
    const generated = idsFixture({ prefix: "db" });
    const explicit = [...(input.ids ?? [])];
    const repo = createSqlJobRepo({ database: fixture.database, clock, ids: { next: () => explicit.shift() ?? generated.next({}) },
        retryPolicy: input.retryPolicy ?? policy, maxJobs: input.maxJobs, observe: input.observe });
    return { ...fixture, clock, repo };
}

function valueOf<T>({ outcome }: { outcome: Outcome<T> }): T {
    if (!outcome.ok) throw new Error(outcome.error.code + ": " + outcome.error.message);
    return outcome.value;
}

function claimOf({ outcome }: { outcome: Outcome<ClaimedJob | null> }): ClaimedJob {
    const value = valueOf({ outcome });
    if (value === null) throw new Error("Expected a due SQL job");
    return value;
}

function snapshot({ native }: ReturnType<typeof setup>) {
    return {
        jobs: native.prepare("SELECT id, tenant_id, idempotency_key, available_at, state, attempts FROM job ORDER BY id").all(),
        attempts: native.prepare("SELECT job_id, sequence, attempt, event_type, state, observed_at FROM job_attempt ORDER BY job_id, sequence").all(),
    };
}

function expectedReceipt({ jobId = "db00001", operationId = "operation", status = "enqueued" }: {
    jobId?: string; operationId?: string; status?: "enqueued" | "existing";
} = {}) {
    return { ok: true, value: { jobId, operationId, status } };
}

afterEach(() => {
    for (const close of closes.splice(0)) close();
});

describe("SQLite job repository contract", () => {
    it("S01a rejects an invalid retry policy during construction", () => {
        expect(() => setup({ retryPolicy: { ...policy, leaseMs: 0 } })).toThrow("Invalid outbox retry policy");
    });

    it("S01b rejects an invalid SQL capacity during construction", () => {
        expect(() => setup({ maxJobs: 0 })).toThrow("Invalid outbox capacity");
    });

    it("S02a shares durable job identity and cancellation between repository and outbox ports", async () => {
        const fixture = setup();
        const { repo } = fixture;
        expect(await repo.enqueue({ ...request, availableAt: 7 })).toEqual(expectedReceipt());
        const key = { id: "db00001", tenantId };
        const scheduled = await repo.outbox.get(key);
        expect({ state: scheduled?.state, when: scheduled?.availableAt, context: scheduled?.context })
            .toEqual({ state: "pending", when: 7, context });
        expect(await repo.outbox.cancel({ ...key, now: 0 })).toBe(true);
        fixture.clock.advance({ milliseconds: 7 });
        expect(await repo.claim({ worker })).toEqual(idle);
        expect(await repo.enqueue(request)).toEqual(expectedReceipt({ status: "existing" }));
        expect(snapshot(fixture)).toEqual({
            jobs: [{ id: key.id, tenant_id: tenantId, idempotency_key: "key", available_at: 7, state: "cancelled", attempts: 0 }],
            attempts: [
                { job_id: key.id, sequence: 1, attempt: 0, event_type: "enqueue", state: "pending", observed_at: 0 },
                { job_id: key.id, sequence: 2, attempt: 0, event_type: "cancel", state: "cancelled", observed_at: 0 },
            ],
        });
    });

    it("S02b delivers exact SQL outcomes to an observer without making persistence depend on telemetry", async () => {
        const events: OutboxEvent[] = [];
        const { repo } = setup({ observe(event) {
            events.push(event);
            throw new Error("Telemetry offline");
        } });
        expect(await repo.enqueue(request)).toEqual(expectedReceipt());
        const { lease } = claimOf({ outcome: await repo.claim({ worker }) });
        expect({ id: lease.id, state: lease.state }).toEqual({ id: "db00001", state: "leased" });
        expect(events).toEqual([
            { operation: "enqueue", outcome: "ok" },
            { operation: "recovery", outcome: "ok" },
            { operation: "claim", outcome: "ok" },
        ]);
    });

    it("S03 claims a seeded collection by due time, creation time and ID with exact decoded requests", async () => {
        const ids = ["z-early", "b-late", "a-late", "highest", "𐀀-job", "\uE000-job"];
        const { clock, repo } = setup({ ids });
        let seed = 0x1201;
        const samples = [{ createdAt: 0, availableAt: 10 }, { createdAt: 1, availableAt: 10 },
            { createdAt: 1, availableAt: 10 }, { createdAt: 2, availableAt: 5 },
            { createdAt: 2, availableAt: 8 }, { createdAt: 2, availableAt: 8 }];
        for (let index = 0; index < 20; index++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            samples.push({ createdAt: 3 + Math.floor(index / 3), availableAt: 1 + seed % 17 });
        }
        const inserted = [];
        for (const [index, sample] of samples.entries()) {
            clock.advance({ milliseconds: sample.createdAt - clock.now({}) });
            const scope = { ...context, traceId: "trace-" + index };
            const domain = { ...job, operationId: "operation-" + index, idempotencyKey: "key-" + index, payload: { amount: index, tags: ["invoice", index] } };
            const id = ids[index] ?? "db" + String(index - ids.length + 1).padStart(5, "0");
            expect(await repo.enqueue({ context: scope, job: domain, availableAt: sample.availableAt }))
                .toEqual(expectedReceipt({ jobId: id, operationId: domain.operationId }));
            inserted.push({ ...sample, id, context: scope, job: domain });
        }
        clock.advance({ milliseconds: 20 - clock.now({}) });
        const expected = inserted.toSorted((a, b) => a.availableAt - b.availableAt || a.createdAt - b.createdAt || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));
        for (const entry of expected) {
            const { lease, context, job } = claimOf({ outcome: await repo.claim({ worker }) });
            expect({ id: lease.id, createdAt: lease.createdAt, availableAt: lease.availableAt, context, job }).toEqual(entry);
        }
        expect(await repo.claim({ worker })).toEqual(idle);
    });

    it("S04 refunds a deferred lease, charges the next retry and excludes a job at the attempt limit", async () => {
        const { clock, repo } = setup({ retryPolicy: { ...policy, maxAttempts: 2 } });
        expect(await repo.enqueue(request)).toEqual(expectedReceipt());
        const first = claimOf({ outcome: await repo.claim({ worker }) }).lease;
        const key = { id: first.id, tenantId };
        const fence = { ...key, token: first.leaseToken!, now: 0 };
        expect(await repo.outbox.complete(fence, { state: "deferred", until: 7 })).toBe(true);
        const deferred = await repo.outbox.get(key);
        expect({ attempts: first.attempts, state: deferred?.state, charged: deferred?.attempts, due: deferred?.availableAt })
            .toEqual({ attempts: 1, state: "retry", charged: 0, due: 7 });
        clock.advance({ milliseconds: 6 });
        expect(await repo.claim({ worker })).toEqual(idle);
        clock.advance({ milliseconds: 1 });
        const afterDeferral = claimOf({ outcome: await repo.claim({ worker }) }).lease;
        expect(afterDeferral.attempts).toBe(1);
        expect(await repo.outbox.complete({ ...key, token: afterDeferral.leaseToken!, now: 7 }, { state: "retry", availableAt: 17 })).toBe(true);
        clock.advance({ milliseconds: 10 });
        const last = claimOf({ outcome: await repo.claim({ worker }) }).lease;
        expect(last.attempts).toBe(2);
        expect(await repo.outbox.complete({ ...key, token: last.leaseToken!, now: 17 }, { state: "retry", availableAt: 37 })).toBe(true);
        clock.advance({ milliseconds: 20 });
        expect(await repo.claim({ worker })).toEqual(idle);
        expect((await repo.outbox.get(key))?.attempts).toBe(2);
    });

    it("S05 fences completion at exact expiry and records lease recovery without freeing the job for replay", async () => {
        const fixture = setup({ retryPolicy: { ...policy, leaseMs: 7 } });
        const { repo, clock } = fixture;
        await repo.enqueue(request);
        const { lease } = claimOf({ outcome: await repo.claim({ worker }) });
        expect({ expiration: lease.leaseExpiresAt, token: lease.leaseToken }).toEqual({ expiration: 7, token: "db00002" });
        const key = { id: lease.id, tenantId };
        expect(await repo.outbox.beginDispatch({ ...key, token: "db00002", now: 0 })).toBe(true);
        clock.advance({ milliseconds: 7 });
        expect(await repo.outbox.complete({ ...key, token: "db00002", now: clock.now({}) }, { state: "succeeded" })).toBe(false);
        expect(await repo.claim({ worker })).toEqual(idle);
        expect(await repo.claim({ worker })).toEqual(idle);
        expect(snapshot(fixture)).toEqual({
            jobs: [{ id: key.id, tenant_id: tenantId, idempotency_key: "key", available_at: 0, state: "reconcile", attempts: 1 }],
            attempts: [
                { job_id: key.id, sequence: 1, attempt: 0, event_type: "enqueue", state: "pending", observed_at: 0 },
                { job_id: key.id, sequence: 2, attempt: 1, event_type: "claim", state: "leased", observed_at: 0 },
                { job_id: key.id, sequence: 3, attempt: 1, event_type: "dispatch", state: "dispatching", observed_at: 0 },
                { job_id: key.id, sequence: 4, attempt: 1, event_type: "recovery", state: "reconcile", observed_at: 7 },
            ],
        });
    });

    it("S06 rolls back a failed SQLite enqueue and successfully persists a later retry", async () => {
        const fixture = setup();
        const { native, repo } = fixture;
        native.exec("CREATE TRIGGER stop_enqueue BEFORE INSERT ON job_attempt BEGIN SELECT RAISE(ABORT, 'private diagnostic'); END");
        expect(await repo.enqueue(request))
            .toEqual({ ok: false, error: { code: "unavailable", message: "Outbox SQL transaction failed", retryable: true } });
        expect(snapshot(fixture)).toEqual({ jobs: [], attempts: [] });
        native.exec("DROP TRIGGER stop_enqueue");
        expect(await repo.enqueue(request)).toEqual(expectedReceipt({ jobId: "db00002" }));
        const applied = claimOf({ outcome: await repo.claim({ worker }) });
        expect(applied.job).toEqual(job);
        expect(applied.lease.id).toBe("db00002");
    });

    it("S07a rejects a malformed worker without acquiring a lease", async () => {
        const fixture = setup();
        await fixture.repo.enqueue(request);
        expect(await fixture.repo.claim({ worker: { workerId: "" } }))
            .toEqual({ ok: false, error: { code: "invalid_input", message: "Invalid worker identity", retryable: false } });
        expect((await fixture.repo.outbox.get({ id: "db00001", tenantId }))?.attempts).toBe(0);
    });

    it("S07b rejects invalid enqueue timing before durable writes", async () => {
        const fixture = setup();
        expect(await fixture.repo.enqueue({ ...request, availableAt: -1 }))
            .toEqual({ ok: false, error: { code: "invalid_input", message: "Invalid job request", retryable: false } });
        expect(snapshot(fixture)).toEqual({ jobs: [], attempts: [] });
    });

    it("S07c leaves the job untouched when enqueue and claim are cancelled before admission", async () => {
        const { repo } = setup();
        const controller = new AbortController();
        controller.abort();
        const options = { signal: controller.signal };
        expect(await repo.enqueue(request, options))
            .toEqual({ ok: false, error: { code: "cancelled", message: "Enqueue cancelled", retryable: false } });
        expect(await repo.enqueue(request)).toEqual(expectedReceipt());
        expect(await repo.claim({ worker }, options))
            .toEqual({ ok: false, error: { code: "cancelled", message: "Claim cancelled", retryable: false } });
        expect((await repo.outbox.get({ id: "db00001", tenantId }))?.attempts).toBe(0);
    });

    it("S07d skips future work while claiming eligible work and admits the future job exactly when due", async () => {
        const { clock, repo } = setup();
        const future = { ...job, idempotencyKey: "future-key", operationId: "future-operation" };
        expect(await repo.enqueue({ context, job: future, availableAt: 10 })).toEqual(expectedReceipt({ operationId: "future-operation" }));
        expect(await repo.enqueue(request)).toEqual(expectedReceipt({ jobId: "db00002" }));
        expect(claimOf({ outcome: await repo.claim({ worker }) }).job).toEqual(job);
        clock.advance({ milliseconds: 9 });
        expect(await repo.claim({ worker })).toEqual(idle);
        clock.advance({ milliseconds: 1 });
        expect(claimOf({ outcome: await repo.claim({ worker }) }).job).toEqual(future);
    });

    // Regression: the enqueue receipt carries the admitted operation ID snapshotted at validation, not the mutable caller input.
    it("S08 binds the enqueue receipt to the admitted operation after a concurrent input edit", async () => {
        const { repo } = setup();
        const mutable = { ...job };
        const pending = repo.enqueue({ context, job: mutable });
        mutable.operationId = "different-operation";
        const receipt = await pending;
        const persisted = claimOf({ outcome: await repo.claim({ worker }) });
        expect(persisted.job.operationId).toBe("operation");
        expect(receipt).toEqual(expectedReceipt({ operationId: persisted.job.operationId }));
    });
});

it.each(['failed', 'cancelled'] as const)('keeps the terminal job reason for %s', async state => {
 const { repo, native } = setup({ observe() { throw Error('offline'); } });
 expect(await repo.enqueue(request)).toEqual(expectedReceipt());
 const key = { id: 'db00001', tenantId };
 if (state === 'failed') {
  const { lease } = claimOf({ outcome: await repo.claim({ worker }) });
  expect(await repo.outbox.complete({ ...key, token: lease.leaseToken!, now: 0 }, { state })).toBe(true);
 } else expect(await repo.outbox.cancel({ ...key, now: 0 })).toBe(true);
 expect(native.prepare('SELECT reason FROM job WHERE id=?').get(key.id)).toEqual({
  reason: state === 'failed' ? 'handler_failed' : 'cancel_requested',
 });
});
