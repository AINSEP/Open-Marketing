import { describe, expect, it } from "vitest";
import { createJobHandlerRegistry } from "../index.js";
import type { JobHandler, TransportResult } from "../index.js";
import { context, job, storedJob } from "./fixtures.js";

const request = { context, job };
const claimed = { ...request, lease: storedJob({ state: "leased", attempts: 1, leaseToken: "fence", leaseExpiresAt: 100 }) };
const success = { kind: "success" } as const;

function attemptHandler(input: { perform?: JobHandler["handle"]; cleanup?: JobHandler["dispose"] } = {}) {
    const ledger: unknown[] = [];
    const handler: JobHandler = {
        async handle(value, options) {
            if (value.job.handler !== job.handler || value.job.operationId !== job.operationId
                || value.job.idempotencyKey !== job.idempotencyKey || value.job.argumentsDigest !== job.argumentsDigest
                || value.context.scope.workspaceId !== context.scope.workspaceId) {
                throw new Error("Unexpected ledger operation");
            }
            const result = input.perform ? await input.perform(value, options) : success;
            if (result.kind === "success") ledger.push(value.job.payload.amount);
            return result;
        },
        async dispose(value) {
            if (input.cleanup) await input.cleanup(value);
            ledger.push("closed");
        },
    };
    return { handler, ledger };
}

describe("handler registry admission contract", () => {
    it("H01a rejects invalid registration capacities", () => {
        for (const maxHandlers of [0, -1, 1.5, 1001, Infinity, NaN]) {
            expect(() => createJobHandlerRegistry({ maxHandlers })).toThrow("Invalid handler capacity");
        }
    });

    it("H01b rejects invalid active capacities and admits the upper endpoints", async () => {
        for (const maxActive of [0, -1, 1.5, 10001, Infinity, NaN]) {
            expect(() => createJobHandlerRegistry({ maxActive })).toThrow("Invalid active attempt capacity");
        }
        const registry = createJobHandlerRegistry({ maxHandlers: 1000, maxActive: 10000 });
        const { handler, ledger } = attemptHandler();
        expect(registry.register({ name: "write", handler })).toEqual({ ok: true, value: { registered: true } });
        expect(await registry.dispatch(request)).toEqual({ ok: true, value: { kind: "completed", jobId: "operation", state: "succeeded" } });
        expect(ledger).toEqual([10]);
    });

    it("H02a accepts generated bounded names and rejects blank or oversized names", async () => {
        const registry = createJobHandlerRegistry({});
        const { handler } = attemptHandler();
        let seed = 1201;
        const names = ["x", "x".repeat(256)];
        for (let index = 0; index < 24; index++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            names.push("name-" + index + "-".repeat(1 + seed % 230));
        }
        for (const name of names) {
            expect(registry.register({ name, handler })).toEqual({ ok: true, value: { registered: true } });
            expect(await registry.unregister({ name })).toEqual({ ok: true, value: { removed: true } });
        }
        for (const name of ["", " \n ", "x".repeat(257)]) {
            expect(registry.register({ name, handler })).toEqual({ ok: false, error: { code: "invalid_input", message: "Invalid handler name", retryable: false } });
        }
    });

    it("H02b keeps the first handler when registering the same name twice", async () => {
        const registry = createJobHandlerRegistry({});
        const first = attemptHandler();
        const replacement = attemptHandler({ perform: async () => ({ kind: "failure", classification: "permanent" }) });
        registry.register({ name: "write", handler: first.handler });
        expect(registry.register({ name: "write", handler: replacement.handler }))
            .toEqual({ ok: false, error: { code: "conflict", message: "Handler already registered or draining", retryable: false } });
        expect(await registry.dispatch(request)).toEqual({ ok: true, value: { kind: "completed", jobId: "operation", state: "succeeded" } });
        expect(first.ledger).toEqual([10]);
    });

    it("H02c refuses a different handler when all registration slots are occupied", () => {
        const registry = createJobHandlerRegistry({ maxHandlers: 1 });
        const { handler } = attemptHandler();
        registry.register({ name: "occupied", handler });
        expect(registry.register({ name: "write", handler }))
            .toEqual({ ok: false, error: { code: "limit_exceeded", message: "Handler capacity reached", retryable: false } });
    });

    it("H03a returns the validation error for malformed ordinary dispatch without applying the effect", async () => {
        const registry = createJobHandlerRegistry({});
        const { handler, ledger } = attemptHandler();
        registry.register({ name: "write", handler });
        expect(await registry.dispatch({ context, job: { ...job, payload: { amount: NaN } } }))
            .toEqual({ ok: false, error: { code: "invalid_input", message: "Invalid handler request", retryable: false } });
        expect(ledger).toEqual([]);
    });

    it("H03b reports an explicit unavailable outcome for an unknown handler", async () => {
        const registry = createJobHandlerRegistry({});
        const { handler, ledger } = attemptHandler();
        registry.register({ name: "different-handler", handler });
        expect(await registry.dispatch(request)).toEqual({ ok: false, error: { code: "unavailable", message: "Job handler unavailable", retryable: false } });
        expect(ledger).toEqual([]);
    });

    it("H03c does not apply an already-cancelled ordinary dispatch", async () => {
        const registry = createJobHandlerRegistry({});
        const { handler, ledger } = attemptHandler();
        registry.register({ name: "write", handler });
        const controller = new AbortController();
        controller.abort();
        expect(await registry.dispatch(request, { signal: controller.signal }))
            .toEqual({ ok: false, error: { code: "cancelled", message: "Dispatch cancelled before effect", retryable: false } });
        expect(ledger).toEqual([]);
        expect(await registry.dispatch(request)).toEqual({ ok: true, value: { kind: "completed", jobId: "operation", state: "succeeded" } });
        expect(ledger).toEqual([10]);
    });

    it("H03d rejects a malformed claim even when no handler would own it", async () => {
        const registry = createJobHandlerRegistry({});
        expect(await registry.dispatchClaim!({ ...claimed, job: { ...job, operationId: "" } }))
            .toEqual({ ok: false, error: { code: "invalid_input", message: "Invalid handler request", retryable: false } });
    });
});

describe("handler dispatch outcomes", () => {
    it.each([
        { title: "H04a maps success to the original operation's success", result: success, state: "succeeded", effects: [10] },
        { title: "H04b maps transient rejection to retry", result: { kind: "failure", classification: "transient" }, state: "retry", effects: [] },
        { title: "H04c maps permanent rejection to failure", result: { kind: "failure", classification: "permanent" }, state: "failed", effects: [] },
        { title: "H04d maps an uncertain result to reconciliation", result: { kind: "failure", classification: "unknown" }, state: "reconcile", effects: [] },
    ] as const)("$title", async ({ result, state, effects }) => {
        const registry = createJobHandlerRegistry({});
        const { handler, ledger } = attemptHandler({ perform: async () => result });
        registry.register({ name: "write", handler });
        expect(await registry.dispatch(request)).toEqual({ ok: true, value: { kind: "completed", jobId: "operation", state } });
        expect(ledger).toEqual(effects);
    });

    it("H05a reconciles a thrown provider timeout and admits an explicit next attempt", async () => {
        const registry = createJobHandlerRegistry({ maxActive: 1 });
        let timedOut = true;
        const { handler, ledger } = attemptHandler({ async perform() {
            if (timedOut) throw new DOMException("Provider acceptance unknown", "TimeoutError");
            return success;
        } });
        registry.register({ name: "write", handler });
        expect(await registry.dispatch(request)).toEqual({ ok: true, value: { kind: "completed", jobId: "operation", state: "reconcile" } });
        expect(ledger).toEqual([]);
        timedOut = false;
        expect(await registry.dispatch(request)).toEqual({ ok: true, value: { kind: "completed", jobId: "operation", state: "succeeded" } });
        expect(ledger).toEqual([10]);
    });

    it("H05b reconciles malformed provider output rather than treating it as approval", async () => {
        const registry = createJobHandlerRegistry({});
        const { handler, ledger } = attemptHandler({ perform: async () =>
            ({ kind: "failure", classification: "try-later" }) as unknown as TransportResult });
        registry.register({ name: "write", handler });
        expect(await registry.dispatch(request)).toEqual({ ok: true, value: { kind: "completed", jobId: "operation", state: "reconcile" } });
        expect(ledger).toEqual([]);
    });

    it("H06a returns fallback for a binding with no claim-specific handler", async () => {
        const registry = createJobHandlerRegistry({});
        const { handler, ledger } = attemptHandler();
        registry.register({ name: "write", handler });
        expect(await registry.dispatchClaim!(claimed)).toEqual({ ok: true, value: null });
        expect(ledger).toEqual([]);
    });

    it("H06b preserves a claim owner's null settlement as a handled attempt", async () => {
        const registry = createJobHandlerRegistry({});
        const { handler, ledger } = attemptHandler();
        registry.register({ name: "write", handler: { ...handler, async handleClaim(input) {
            if (input.lease.leaseToken !== "fence") throw new Error("Wrong claim fence");
            ledger.push({ operation: input.job.operationId, token: input.lease.leaseToken });
            return { ok: true, value: null };
        } } });
        expect(await registry.dispatchClaim!(claimed)).toEqual({ ok: true, value: { settled: null } });
        expect(ledger).toEqual([{ operation: "operation", token: "fence" }]);
    });

    it("H06c returns the claim owner's typed failure intact", async () => {
        const registry = createJobHandlerRegistry({});
        const { handler } = attemptHandler();
        const outcome = { ok: false, error: { code: "conflict", message: "The supplied fence was retired", retryable: false } } as const;
        registry.register({ name: "write", handler: { ...handler, async handleClaim(input) {
            if (input.lease.leaseToken !== "fence") throw new Error("Wrong claim fence");
            return outcome;
        } } });
        expect(await registry.dispatchClaim!(claimed)).toEqual(outcome);
    });

    it("H06d reports unavailable when the claim owner throws after recording the effect", async () => {
        const registry = createJobHandlerRegistry({});
        const { handler, ledger } = attemptHandler();
        registry.register({ name: "write", handler: { ...handler, async handleClaim(input) {
            if (input.lease.leaseToken !== "fence") throw new Error("Wrong claim fence");
            ledger.push(input.job.operationId);
            throw new Error("Settlement unavailable");
        } } });
        expect(await registry.dispatchClaim!(claimed))
            .toEqual({ ok: false, error: { code: "unavailable", message: "Job handler attempt failed", cause: "Error", retryable: false } });
        expect(ledger).toEqual(["operation"]);
    });

    // Regression: claim dispatch calls handleClaim on its handler, so methods that use this keep their receiver.
    it("H07 binds a claim-owner method to its handler receiver", async () => {
        const registry = createJobHandlerRegistry({});
        const { handler, ledger } = attemptHandler();
        const receiver: JobHandler = {
            ...handler,
            async handleClaim(input) {
                if (input.lease.leaseToken !== "fence") throw new Error("Wrong claim fence");
                return { ok: true, value: await this.handle({ context: input.context, job: input.job }) };
            },
        };
        registry.register({ name: "write", handler: receiver });
        expect(await registry.dispatchClaim!(claimed)).toEqual({ ok: true, value: { settled: success } });
        expect(ledger).toEqual([10]);
    });

    it("H08 releases an active slot only after the admitted dispatch completes", async () => {
        const registry = createJobHandlerRegistry({ maxActive: 1 });
        const entered = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<TransportResult>();
        const replacement = { ...request, job: { ...job, payload: { amount: 20 } } };
        const { handler, ledger } = attemptHandler({ async perform({ job }) {
            if (job.payload.amount === 20) return success;
            entered.resolve();
            return finish.promise;
        } });
        registry.register({ name: "write", handler });
        const running = registry.dispatch(request);
        await entered.promise;
        expect(await registry.dispatch(replacement))
            .toEqual({ ok: false, error: { code: "limit_exceeded", message: "Active attempt capacity reached", retryable: false } });
        expect(ledger).toEqual([]);
        finish.resolve(success);
        const completed = { ok: true, value: { kind: "completed", jobId: "operation", state: "succeeded" } };
        expect(await running).toEqual(completed);
        expect(await registry.dispatch(replacement)).toEqual(completed);
        expect(ledger).toEqual([10, 20]);
    });

    it("H14 applies the validated argument snapshot when a caller edits the in-flight input", async () => {
        const registry = createJobHandlerRegistry({});
        const entered = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<TransportResult>();
        const { handler, ledger } = attemptHandler({ async perform() { entered.resolve(); return finish.promise; } });
        registry.register({ name: "write", handler });
        const payload = { amount: 10 };
        const running = registry.dispatch({ context, job: { ...job, payload } });
        await entered.promise;
        payload.amount = 500;
        finish.resolve(success);
        expect(await running).toEqual({ ok: true, value: { kind: "completed", jobId: "operation", state: "succeeded" } });
        expect(ledger).toEqual([10]);
    });
});

describe("handler registry retirement contract", () => {
    it("H09 shares retirement and closes the handler after its admitted effect", async () => {
        const registry = createJobHandlerRegistry({});
        const entered = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<TransportResult>();
        const { handler, ledger } = attemptHandler({ async perform() { entered.resolve(); return finish.promise; } });
        registry.register({ name: "write", handler });
        const active = registry.dispatch(request);
        await entered.promise;
        const first = registry.unregister({ name: "write" });
        const second = registry.unregister({ name: "write" });
        expect(await registry.dispatch(request)).toEqual({ ok: false, error: { code: "unavailable", message: "Job handler unavailable", retryable: false } });
        expect(registry.register({ name: "write", handler }))
            .toEqual({ ok: false, error: { code: "conflict", message: "Handler already registered or draining", retryable: false } });
        expect(ledger).toEqual([]);
        finish.resolve(success);
        expect(await active).toEqual({ ok: true, value: { kind: "completed", jobId: "operation", state: "succeeded" } });
        const removed = { ok: true, value: { removed: true } };
        expect(await Promise.all([first, second])).toEqual([removed, removed]);
        expect(ledger).toEqual([10, "closed"]);
        expect(await registry.unregister({ name: "write" })).toEqual({ ok: true, value: { removed: false } });
        expect(registry.register({ name: "write", handler: attemptHandler().handler })).toEqual({ ok: true, value: { registered: true } });
    });

    it("H10 reports a cleanup failure and allows a fresh handler under the retired name", async () => {
        const registry = createJobHandlerRegistry({});
        const failing = attemptHandler({ async cleanup() { throw new Error("Private cleanup detail"); } });
        registry.register({ name: "write", handler: failing.handler });
        expect(await registry.unregister({ name: "write" }))
            .toEqual({ ok: false, error: { code: "unavailable", message: "Job handler disposal failed", cause: "Error", retryable: false } });
        const fresh = attemptHandler();
        expect(registry.register({ name: "write", handler: fresh.handler })).toEqual({ ok: true, value: { registered: true } });
        expect(await registry.dispatch(request)).toEqual({ ok: true, value: { kind: "completed", jobId: "operation", state: "succeeded" } });
        expect(fresh.ledger).toEqual([10]);
    });

    it("H11 rejects a concurrent reset and new registration until the running reset drains", async () => {
        const registry = createJobHandlerRegistry({});
        const entered = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<TransportResult>();
        const { handler, ledger } = attemptHandler({ async perform() { entered.resolve(); return finish.promise; } });
        registry.register({ name: "write", handler });
        const active = registry.dispatch(request);
        await entered.promise;
        const reset = registry.reset({});
        const competing = registry.reset({});
        expect(registry.register({ name: "replacement", handler }))
            .toEqual({ ok: false, error: { code: "unavailable", message: "Handler registry closed", retryable: false } });
        finish.resolve(success);
        expect(await active).toEqual({ ok: true, value: { kind: "completed", jobId: "operation", state: "succeeded" } });
        expect(await reset).toEqual({ ok: true, value: { reset: true } });
        expect(await competing).toEqual({ ok: false, error: { code: "conflict", message: "Handler reset already running", retryable: false } });
        expect(ledger).toEqual([10, "closed"]);
        expect(registry.register({ name: "replacement", handler: attemptHandler().handler }))
            .toEqual({ ok: true, value: { registered: true } });
    });

    it("H12a permanently closes administration without disposing the same handler twice", async () => {
        const registry = createJobHandlerRegistry({});
        const { handler, ledger } = attemptHandler();
        registry.register({ name: "write", handler });
        const disposed = { ok: true, value: { disposed: true } };
        expect(await registry.dispose({})).toEqual(disposed);
        expect(await registry.dispose({})).toEqual(disposed);
        expect(ledger).toEqual(["closed"]);
        expect(registry.register({ name: "write", handler }))
            .toEqual({ ok: false, error: { code: "unavailable", message: "Handler registry closed", retryable: false } });
    });

    it("H12b preserves a failed cleanup outcome from reset and disposal", async () => {
        const failing = attemptHandler({ async cleanup() { throw new Error("Cleanup failed"); } });
        const resetRegistry = createJobHandlerRegistry({});
        resetRegistry.register({ name: "write", handler: failing.handler });
        const error = { ok: false, error: { code: "unavailable", message: "Job handler disposal failed", cause: "Error", retryable: false } };
        expect(await resetRegistry.reset({})).toEqual(error);
        const disposedRegistry = createJobHandlerRegistry({});
        disposedRegistry.register({ name: "write", handler: failing.handler });
        expect(await disposedRegistry.dispose({})).toEqual(error);
        expect(disposedRegistry.register({ name: "write", handler: failing.handler }))
            .toEqual({ ok: false, error: { code: "unavailable", message: "Handler registry closed", retryable: false } });
    });
});
