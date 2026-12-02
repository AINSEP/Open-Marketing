import { createHash, createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { destinationIdentifierHash, identifierDigest, normalizeEmail, normalizePhoneE164 } from "../index.js";

const invalid = { ok: false, error: { code: "invalid_input", message: "Invalid identifier", retryable: false } };

function* samples(required: { seed: number; size: number }) {
  let state = required.seed;
  for (let index = 0; index < required.size; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    yield state;
  }
}

it("round-trips seeded email variants while retaining local dots and plus aliases", () => {
  for (const sample of samples({ seed: 1201, size: 96 })) {
    const token = sample.toString(36);
    const canonical = `pat.${token}+news@example.test`;
    const raw = ` \tPaT.${token.toUpperCase()}+NeWs@EXAMPLE.TEST \n`;
    const result = { ok: true, value: canonical };
    expect(normalizeEmail({ raw }), raw).toEqual(result);
    expect(normalizeEmail({ raw: canonical }), canonical).toEqual(result);
  }
});

it("accepts the 254-character email boundary and rejects longer normalized values", () => {
  for (const sample of samples({ seed: 908, size: 64 })) {
    const length = 248 + sample % 14;
    const raw = "a".repeat(length - "@example.test".length) + "@example.test";
    expect(normalizeEmail({ raw: ` ${raw} ` }), `length=${length}`)
      .toEqual(length <= 254 ? { ok: true, value: raw } : invalid);
  }
});

it("limits raw email input before removing surrounding whitespace", () => {
  const canonical = "pat@example.test";
  for (const sample of samples({ seed: 17, size: 64 })) {
    const length = 317 + sample % 8;
    const raw = canonical.padEnd(length, " ");
    expect(normalizeEmail({ raw }), `raw length=${length}`)
      .toEqual(length <= 320 ? { ok: true, value: canonical } : invalid);
  }
});

it("round-trips seeded national phone renderings through E.164", () => {
  for (const sample of samples({ seed: 384, size: 96 })) {
    const suffix = String(sample % 10_000).padStart(4, "0");
    const canonical = `+1213373${suffix}`;
    const national = ` (213) 373-${suffix} `;
    const result = { ok: true, value: canonical };
    expect(normalizePhoneE164({ raw: national }, { country: "US" }), national).toEqual(result);
    expect(normalizePhoneE164({ raw: canonical }), canonical).toEqual(result);
  }
});

it("rejects seeded extensions instead of projecting the base phone number", () => {
  for (const sample of samples({ seed: 180, size: 64 })) {
    const raw = `+12133734253 ext. ${sample % 10_000}`;
    expect(normalizePhoneE164({ raw }), raw).toEqual(invalid);
  }
});

it("rejects phone numbers embedded in seeded caller labels", () => {
  for (const sample of samples({ seed: 911, size: 64 })) {
    const raw = `caller-${sample.toString(36)} +12133734253`;
    expect(normalizePhoneE164({ raw }, { country: "US" }), raw).toEqual(invalid);
  }
});

it("accepts exactly the supported HMAC key sizes and derives an independent digest", () => {
  const text = "pat@example.test";
  for (const length of [0, 1, 32, 4095, 4096, 4097]) {
    const key = new Uint8Array(length).fill(0x3a);
    const expected = createHmac("sha256", key).update('["om.contacts.hmac.v1","email","v1","pat@example.test"]').digest("hex");
    expect(identifierDigest({ kind: "email", normalizedValue: text, key, keyVersion: "v1" }), `key length=${length}`)
      .toEqual(length >= 1 && length <= 4096 ? { ok: true, value: expected } : invalid);
  }
});

it("hashes destination values as UTF-8 SHA-256 across the length contract", () => {
  for (const length of [0, 1, 16, 2047, 2048, 2049]) {
    const normalizedValue = "é".repeat(length);
    const expected = createHash("sha256").update(Buffer.from(normalizedValue, "utf8")).digest("hex");
    expect(destinationIdentifierHash({ normalizedValue }), `length=${length}`)
      .toEqual(length >= 1 && length <= 2048 ? { ok: true, value: expected } : invalid);
  }
});
