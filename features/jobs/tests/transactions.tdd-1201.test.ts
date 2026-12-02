import { afterEach, describe, expect, it } from "vitest";
import { createDomainIntentTransaction, createSqlJobRepo, jobTenant } from "../index.js";
import type { DomainIntentSqlWriter } from "../index.js";
import { clockFixture, context, idsFixture, job, policy } from "./fixtures.js";
import { sqliteFixture } from "./sql-fixture.js";

const input = { context, job, intentId: "intent-payment" };
const tenantId = jobTenant({ context });
const worker = { workerId: "worker" };
const transientRejection = { ok: false, error: { code: "conflict", message: "Invoice was locked", retryable: false } } as const;
const cancelled = { ok: false, error: { code: "cancelled", message: "Domain intent commit cancelled", retryable: false } };
const closes: (() => void)[] = [];

function setup(required: { maxJobs?: number; afterWrite?: DomainIntentSqlWriter["write"] } = {}) {
    const fixture = sqliteFixture({});
    closes.push(fixture.close);
    const clock = clockFixture({});
    const ids = idsFixture({});
    fixture.native.exec("CREATE TABLE payment_intent (tenant_id TEXT, intent_id TEXT, job_id TEXT, operation_id TEXT, amount INTEGER, trace_id TEXT, PRIMARY KEY (tenant_id, intent_id), FOREIGN KEY (job_id) REFERENCES job(id))");
    const repo = createSqlJobRepo({ database: fixture.database, clock, ids, retryPolicy: policy });
    const port = createDomainIntentTransaction({ database: fixture.database, clock, ids, maxJobs: required.maxJobs, writer: {
        async write(write) {
            const tenant = jobTenant(write);
            const amount = write.job.payload.amount;
            if (typeof amount !== "number" || write.job.operationId !== write.receipt.operationId) throw new Error("Invalid payment identity");
            await write.session.query({
                text: "INSERT INTO payment_intent (tenant_id, intent_id, job_id, operation_id, amount, trace_id) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id,intent_id) DO NOTHING",
                values: [tenant, write.intentId, write.receipt.jobId, write.job.operationId, amount, write.context.traceId],
            });
            const saved = await write.session.query({
                text: "SELECT job_id, operation_id, amount FROM payment_intent WHERE tenant_id = $1 AND intent_id = $2",
                values: [tenant, write.intentId],
            });
            const row = saved.rows[0];
            if (row?.job_id !== write.receipt.jobId || row.operation_id !== write.job.operationId || row.amount !== amount) return transientRejection;
            return required.afterWrite ? required.afterWrite(write) : { ok: true, value: undefined };
        },
    } });
    return { ...fixture, clock, repo, port };
}

function persisted({ native }: ReturnType<typeof setup>) {
    return {
        intents: native.prepare("SELECT tenant_id, intent_id, job_id, operation_id, amount, trace_id FROM payment_intent ORDER BY intent_id").all(),
        jobs: native.prepare("SELECT id, state, attempts, available_at FROM job ORDER BY id").all(),
        journal: native.prepare("SELECT job_id, sequence, event_type, state FROM job_attempt ORDER BY job_id, sequence").all(),
    };
}

const empty = { intents: [], jobs: [], journal: [] };
const firstReceipt = { ok: true, value: { jobId: "id00001", operationId: "operation", status: "enqueued" } };

function pendingRows({ id, availableAt }: { id: string; availableAt: number }) {
    return {
        intents: [{ tenant_id: tenantId, intent_id: input.intentId, job_id: id, operation_id: "operation", amount: 10, trace_id: context.traceId }],
        jobs: [{ id, state: "pending", attempts: 0, available_at: availableAt }],
        journal: [{ job_id: id, sequence: 1, event_type: "enqueue", state: "pending" }],
    };
}

afterEach(() => {
    for (const close of closes.splice(0)) close();
});

describe("SQLite domain intent transaction contract", () => {
    it("X01 enforces positive integer transaction capacities through both boundaries", async () => {
        const { database, clock } = setup();
        const common = { database, clock, ids: idsFixture({}), writer: { async write() { throw new Error("Construction must be inert"); } } };
        for (const maxJobs of [0, NaN, 1.5, -1, 100001, Infinity]) {
            expect(() => createDomainIntentTransaction({ ...common, maxJobs })).toThrow("Invalid outbox capacity");
        }
        const smallest = setup({ maxJobs: 1 });
        const largest = setup({ maxJobs: 100000 });
        expect(await smallest.port.commit(input)).toEqual(firstReceipt);
        expect(await largest.port.commit(input)).toEqual(firstReceipt);
    });

    it("X02a returns cancellation before staging a pre-aborted intent", async () => {
        const fixture = setup();
        const controller = new AbortController();
        controller.abort();
        expect(await fixture.port.commit(input, { signal: controller.signal })).toEqual(cancelled);
        expect(persisted(fixture)).toEqual(empty);
        expect(await fixture.port.commit(input)).toEqual(firstReceipt);
    });

    it("X02b rejects invalid intent IDs before writing either table", async () => {
        const fixture = setup();
        for (const intentId of ["", "x".repeat(257)]) {
            expect(await fixture.port.commit({ ...input, intentId }))
                .toEqual({ ok: false, error: { code: "invalid_input", message: "Invalid intent identity", retryable: false } });
        }
        expect(persisted(fixture)).toEqual(empty);
    });

    it("X02c returns a typed rejection for malformed job arguments or eligibility", async () => {
        const fixture = setup();
        const error = { ok: false, error: { code: "invalid_input", message: "Invalid transactional job request", retryable: false } };
        expect(await fixture.port.commit({ ...input, availableAt: 1.25 })).toEqual(error);
        expect(await fixture.port.commit({ ...input, job: { ...job, payload: { amount: Infinity } } })).toEqual(error);
        expect(persisted(fixture)).toEqual(empty);
    });

    it("X03 returns the same durable job ID across duplicates and preserves its first schedule", async () => {
        const fixture = setup();
        expect(await fixture.port.commit({ ...input, availableAt: 12 })).toEqual(firstReceipt);
        const duplicate = await fixture.port.commit({ ...input, availableAt: 101 });
        expect(duplicate).toEqual({ ok: true, value: { jobId: "id00001", operationId: "operation", status: "existing" } });
        expect(persisted(fixture)).toEqual(pendingRows({ id: "id00001", availableAt: 12 }));
        expect(await fixture.repo.claim({ worker })).toEqual({ ok: true, value: null });
    });

    it("X04 preserves the first payment when its key is reused for a different domain intent", async () => {
        const fixture = setup();
        expect(await fixture.port.commit(input)).toEqual(firstReceipt);
        expect(await fixture.port.commit({ ...input, intentId: "changed-intent", job: { ...job, payload: { amount: 999 } } }))
            .toEqual({ ok: false, error: { code: "conflict", message: "Idempotency key already binds another intent", retryable: false } });
        expect(persisted(fixture)).toEqual(pendingRows({ id: "id00001", availableAt: 0 }));
    });

    it("X05 rolls back a typed writer rejection after its SQL and allows the same intent to retry", async () => {
        let reject = true;
        const fixture = setup({ async afterWrite() { return reject ? transientRejection : { ok: true, value: undefined }; } });
        expect(await fixture.port.commit(input)).toEqual(transientRejection);
        expect(persisted(fixture)).toEqual(empty);
        reject = false;
        expect(await fixture.port.commit(input)).toEqual({ ok: true, value: { jobId: "id00002", operationId: "operation", status: "enqueued" } });
        expect(persisted(fixture)).toEqual(pendingRows({ id: "id00002", availableAt: 0 }));
    });

    it("X06 rolls back a thrown writer failure after its SQL and allows a fresh commit", async () => {
        let fail = true;
        const fixture = setup({ async afterWrite() {
            if (fail) throw new Error("Private database diagnostic");
            return { ok: true, value: undefined };
        } });
        expect(await fixture.port.commit(input)).toEqual({
            ok: false, error: { code: "unavailable", message: "Job storage unavailable or invalid; durable state requires recovery", retryable: true },
        });
        expect(persisted(fixture)).toEqual(empty);
        fail = false;
        expect(await fixture.port.commit(input)).toEqual({ ok: true, value: { jobId: "id00002", operationId: "operation", status: "enqueued" } });
        expect(persisted(fixture)).toEqual(pendingRows({ id: "id00002", availableAt: 0 }));
    });

    it("X07 rolls back the intent, outbox and journal when cancelled while its writer is in flight", async () => {
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const controller = new AbortController();
        const fixture = setup({ async afterWrite() {
            entered.resolve();
            await release.promise;
            return { ok: true, value: undefined };
        } });
        const committing = fixture.port.commit(input, { signal: controller.signal });
        await entered.promise;
        controller.abort();
        release.resolve();
        expect(await committing).toEqual(cancelled);
        expect(persisted(fixture)).toEqual(empty);
    });

    it("X08 persists the admitted intent snapshot when the caller edits the request in flight", async () => {
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const fixture = setup();
        const blocker = fixture.database.transaction({ async work() {
            entered.resolve();
            await release.promise;
        } });
        await entered.promise;
        const changing = { ...input, context: structuredClone(context), job: { ...job, payload: { amount: 10 } }, availableAt: 21 };
        const committing = fixture.port.commit(changing);
        changing.intentId = "changed-intent";
        changing.availableAt = 200;
        changing.context.traceId = "changed-trace";
        changing.job.operationId = "changed-operation";
        changing.job.payload.amount = 112;
        release.resolve();
        await blocker;
        expect(await committing).toEqual(firstReceipt);
        expect(persisted(fixture)).toEqual(pendingRows({ id: "id00001", availableAt: 21 }));
    });

    // Regression: the domain-intent transaction restores the typed capacity error after rollback instead of reporting retryable unavailability.
    it("X09a refuses an over-capacity intent while preserving the existing job and domain row", async () => {
        const fixture = setup({ maxJobs: 1 });
        expect(await fixture.port.commit(input)).toEqual(firstReceipt);
        const refused = await fixture.port.commit({ ...input, intentId: "intent-capacity", job: { ...job, idempotencyKey: "key-capacity" } });
        expect(persisted(fixture)).toEqual(pendingRows({ id: "id00001", availableAt: 0 }));
        expect(refused).toEqual({ ok: false, error: { code: "limit_exceeded", message: "Outbox capacity reached", retryable: false } });
    });

    it("X09b rolls back the job and domain writes when the SQLite journal insert fails", async () => {
        const fixture = setup();
        fixture.native.exec("CREATE TRIGGER reject_journal BEFORE INSERT ON job_attempt BEGIN SELECT RAISE(ABORT, 'journal unavailable'); END");
        expect(await fixture.port.commit(input)).toEqual({
            ok: false, error: { code: "unavailable", message: "Job storage unavailable or invalid; durable state requires recovery", retryable: true },
        });
        expect(persisted(fixture)).toEqual(empty);
        fixture.native.exec("DROP TRIGGER reject_journal");
        expect(await fixture.port.commit(input)).toEqual({ ok: true, value: { jobId: "id00002", operationId: "operation", status: "enqueued" } });
        expect(persisted(fixture)).toEqual(pendingRows({ id: "id00002", availableAt: 0 }));
    });
});
