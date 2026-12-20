import { expect, it } from "vitest";
import { digestArguments } from "../index.js";

it("retains the digest bound to persisted approvals for numeric and Unicode keys", () => {
 const outcome = digestArguments({ arguments: { "10": "ten", "2": "two", "\ue000": "bmp", "🧪": "astral", a: [2, 1] } });
 expect(outcome).toEqual({ ok: true, value: "6ff74050889d9f962981c65b529916739fa27a00c8685e7f6f598fd8dc9f3a87" });
});
