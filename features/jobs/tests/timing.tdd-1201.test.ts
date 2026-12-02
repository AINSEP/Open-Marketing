import { describe, expect, it } from "vitest";
import { enqueueTimingSchema } from "../src/timing.js";

describe("enqueue timing contract", () => {
    it("T01 leaves omitted and explicitly undefined eligibility unspecified", () => {
        expect(enqueueTimingSchema.parse({})).toStrictEqual({});
        expect(enqueueTimingSchema.parse({ availableAt: undefined })).toStrictEqual({ availableAt: undefined });
    });

    it("T02 round-trips generated safe UTC millisecond values exactly", () => {
        let seed = 0xd1201;
        const epochs = [0, 1, 2 ** 32, Number.MAX_SAFE_INTEGER];
        for (let sample = 0; sample < 60; sample++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            epochs.push(seed * (2 ** 20) + (seed >>> 12));
        }
        for (const availableAt of epochs) {
            const value = { availableAt };
            expect(enqueueTimingSchema.parse(JSON.parse(JSON.stringify(value)))).toStrictEqual(value);
        }
    });

    it("T03 rejects generated invalid epochs and forbids coercion", () => {
        let seed = 1201;
        const invalid: unknown[] = [null, true, "0", NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1];
        for (let sample = 0; sample < 24; sample++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            invalid.push(-seed - 1, seed + 0.25, String(seed));
        }
        for (const availableAt of invalid) {
            expect(enqueueTimingSchema.safeParse({ availableAt }).success, String(availableAt)).toBe(false);
        }
    });

    it("T04 rejects extra fields rather than masking a scheduling typo", () => {
        expect(enqueueTimingSchema.safeParse({ availableAt: 0, availableAfter: 2 }).success).toBe(false);
    });
});
