import { describe, expect, it } from "vitest";
import { canonicalJson, decodeJob } from "../src/schema.js";
import { createMemoryJobRepo } from "../index.js";
import { clockFixture, context, idsFixture, job, policy } from "./fixtures.js";
describe("bounded canonical job JSON", () => {
    it("sorts nested keys, preserves array order and rejects cycles/accessors/lossy values", () => {
        expect(canonicalJson({ value: { z: [2, { b: 2, a: 1 }], a: 1 } })).toBe('{"a":1,"z":[2,{"a":1,"b":2}]}');
        const cycle: Record<string, unknown> = {}; cycle.loop = cycle;
        const accessors = Object.defineProperty({}, "secret", { enumerable: true, get() { throw new Error("Getter must never run"); } });
        for (const value of [cycle, accessors, { bad: undefined }, { bad: NaN }, { bad: Infinity }, { bad: new Date(0) }, { bad: 1n }, new Array(2)]) {
            expect(() => canonicalJson({ value })).toThrow(TypeError);
        }
    });
    it("bounds depth, nodes and escaped output before persistence", async () => {
        const repo = createMemoryJobRepo({ clock: clockFixture({}), ids: idsFixture({}), retryPolicy: policy });
        const nested: Record<string, unknown> = {}; let leaf = nested;
        for (let index = 0; index < 20; index++) { const next = {}; leaf.next = next; leaf = next; }
        expect(await repo.enqueue({ context, job: { ...job, payload: nested } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
        expect(await repo.enqueue({ context, job: { ...job, payload: { nodes: Array.from({ length: 10001 }, () => 1) } } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
        expect(await repo.enqueue({ context, job: { ...job, payload: { escaped: "\n".repeat(140000) } } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
        expect(await repo.claim({ worker: { workerId: "worker" } })).toEqual({ ok: true, value: null });
    });
});

it("round-trips the persisted job payload and its argument digest byte for byte", () => {
    const payload = { "10": "ten", "2": "two", "\ue000": "bmp", "🧪": "astral", a: [2, 1] };
    const argumentsDigest = "6ff74050889d9f962981c65b529916739fa27a00c8685e7f6f598fd8dc9f3a87";
    const persisted = '{"argumentsDigest":"6ff74050889d9f962981c65b529916739fa27a00c8685e7f6f598fd8dc9f3a87","handler":"write","idempotencyKey":"key","operationId":"operation","payload":{"2":"two","10":"ten","a":[2,1],"🧪":"astral","\uE000":"bmp"}}';
    expect(canonicalJson({ value: { ...job, argumentsDigest, payload } })).toBe(persisted);
    expect(decodeJob({ payload: persisted })).toEqual({ ...job, argumentsDigest, payload });
});
