import { describe, expect, it } from "vitest";
import { failureCompletion, retryDelay, validateRetryPolicy } from "../index.js";
import { policy } from "./fixtures.js";

const limit = Number.MAX_SAFE_INTEGER;

describe("retry policy contract", () => {
    it("R01 accepts generated valid policies and both attempt limits", () => {
        let seed = 1201;
        const forms = [{ maxAttempts: 1, baseDelayMs: limit, maxDelayMs: limit, leaseMs: limit }];
        for (let sample = 0; sample < 40; sample++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            const baseDelayMs = 1 + seed % 10000;
            forms.push({ maxAttempts: 1 + seed % 1000, baseDelayMs, maxDelayMs: baseDelayMs + seed, leaseMs: seed + 1 });
        }
        forms.push({ ...policy, maxAttempts: 1000 });
        for (const form of forms) expect(validateRetryPolicy(form)).toBeUndefined();
    });

    it("R02 rejects zero, negative, fractional, nonfinite and unsafe fields", () => {
        const fields = ["maxAttempts", "baseDelayMs", "maxDelayMs", "leaseMs"] as const;
        for (const field of fields) {
            for (const value of [0, -1, 1.5, NaN, Infinity, -Infinity, limit + 1]) {
                expect(() => validateRetryPolicy({ ...policy, [field]: value }), `${field}=${value}`).toThrow(RangeError);
            }
        }
    });

    it("R03 rejects a base delay greater than the cap", () => {
        expect(() => validateRetryPolicy({ ...policy, baseDelayMs: policy.maxDelayMs + 1 })).toThrow("Invalid outbox retry policy");
    });

    it("R04 rejects a policy with more than one thousand attempts", () => {
        expect(() => validateRetryPolicy({ ...policy, maxAttempts: 1001 })).toThrow("Invalid outbox retry policy");
    });

    it("R05 doubles from the first-attempt base until reaching the delay cap", () => {
        let seed = 0x1201;
        for (let sample = 0; sample < 48; sample++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            const baseDelayMs = 1 + seed % 700;
            const maxDelayMs = 2 * baseDelayMs + seed % 13000;
            const input = { ...policy, baseDelayMs, maxDelayMs };
            let expected = baseDelayMs;
            const schedule = Array.from({ length: 17 }, () => {
                const next = expected;
                expected = Math.min(expected + expected, maxDelayMs);
                return next;
            });
            expect(schedule.map((_, index) => retryDelay({ policy: input, attempt: index + 1 }))).toEqual(schedule);
            expect(retryDelay({ policy: input, attempt: limit })).toBe(maxDelayMs);
        }
        expect(retryDelay({ attempt: 54, policy: { ...policy, baseDelayMs: 1, maxDelayMs: limit } })).toBe(limit);
    });

    it("R06 rejects nonpositive and non-safe-integer attempt indices", () => {
        for (const attempt of [0, -1, 1.5, NaN, Infinity, -Infinity, limit + 1]) {
            expect(() => retryDelay({ attempt, policy }), `attempt=${attempt}`).toThrow("Invalid attempt number");
        }
    });
});

describe("failure completion contract", () => {
    it.each([
        { title: "R07 schedules a known transient result from the completed attempt", kind: "transient", attempt: 2, idempotent: false, completion: { state: "retry", availableAt: 57 } },
        { title: "R08 fails a transient result at the attempt limit", kind: "transient", attempt: 3, idempotent: true, completion: { state: "failed" } },
        { title: "R09 fails a permanent result with budget left", kind: "permanent", attempt: 1, idempotent: true, completion: { state: "failed" } },
        { title: "R10 reconciles an unknown non-idempotent result with budget left", kind: "unknown", attempt: 1, idempotent: false, completion: { state: "reconcile" } },
        { title: "R11 schedules an unknown idempotent result with budget left", kind: "unknown", attempt: 1, idempotent: true, completion: { state: "retry", availableAt: 47 } },
        { title: "R12 reconciles an unknown idempotent result at the attempt limit", kind: "unknown", attempt: 3, idempotent: true, completion: { state: "reconcile" } },
    ] as const)("$title", ({ kind, attempt, idempotent, completion }) => {
        expect(failureCompletion({ kind, attempt, idempotent, policy, now: 37 })).toEqual(completion);
    });

    it("R13 reconciles only when the computed retry epoch exceeds the safe range", () => {
        const failure = { kind: "transient", attempt: 1, idempotent: false, policy } as const;
        expect(failureCompletion({ ...failure, now: limit - policy.baseDelayMs })).toEqual({ state: "retry", availableAt: limit });
        expect(failureCompletion({ ...failure, now: limit - policy.baseDelayMs + 1 })).toEqual({ state: "reconcile" });
    });
});
