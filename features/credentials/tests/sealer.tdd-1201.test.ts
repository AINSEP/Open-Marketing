import { describe, expect, it } from "vitest";
import { createAesGcmSecretSealer, createCredentialKeyring } from "../index.js";
import type { KeyringPort, Outcome } from "../index.js";
import { configuration, reference, value } from "./fixtures.js";

const master = new Uint8Array(32).fill(29);
const unavailable = { ok: false, error: { code: "unavailable", message: "Credential operation denied", retryable: true } } as const;
const denied = { ok: false, error: { code: "forbidden", message: "Credential operation denied", retryable: false } } as const;
const invalid = { ok: false, error: { code: "invalid_input", message: "Credential operation denied", retryable: false } } as const;

function createVault(required: { keyring?: KeyringPort } = {}) {
  let nonce = 0;
  return createAesGcmSecretSealer({
    configuration,
    keyring: required.keyring ?? createCredentialKeyring({ async loadMaster() { return { ok: true, value: master }; } }),
    randomBytes: ({ size }) => new Uint8Array(size).fill(++nonce),
  });
}

function seededSamples() {
  let state = 0xa43ce983;
  function next() {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  }
  return Array.from({ length: 24 }, () => ({
    version: 2 + next() % 2147483645,
    plaintext: " fixture-" + Array.from({ length: 1 + next() % 32 }, () => ["é", "🧪", "\0", "中", "x"][next() % 5]).join("") + " ",
  }));
}

describe("credential keyring", () => {
  it("derives stable, distinct keys for seeded credential versions", async () => {
    const keyring = createCredentialKeyring({ async loadMaster() { return { ok: true, value: master }; } });
    const versions = seededSamples().map(sample => sample.version);
    const keys = await Promise.all(versions.map(async version => Buffer.from(value({ outcome: await keyring.resolve({ configuration, version }) })).toString("hex")));
    expect(keys).toEqual([...new Set(keys)]);
    expect(Buffer.from(value({ outcome: await keyring.resolve({ configuration, version: versions[0] }) })).toString("hex")).toBe(keys[0]);
  });

  it("rejects a misconfigured master loader request", async () => {
    const keyring = createCredentialKeyring({ async loadMaster() { return { ok: true, value: master }; } });
    expect(await keyring.resolve({ configuration: { ...configuration, hkdfSalt: "short" }, version: 1 })).toEqual(invalid);
  });

  it("rejects versions outside the supported integer interval", async () => {
    const keyring = createCredentialKeyring({ async loadMaster() { return { ok: true, value: master }; } });
    for (const version of [0, -1, 1.5, 2147483648]) {
      expect(await keyring.resolve({ configuration, version })).toEqual(invalid);
    }
  });

  it("rejects master material of the wrong length", async () => {
    const keyring = createCredentialKeyring({ async loadMaster() { return { ok: true, value: master.slice(1) }; } });
    expect(await keyring.resolve({ configuration, version: 1 })).toEqual(unavailable);
  });

  it("redacts the master loader failure message and can resolve on a later request", async () => {
    let loaderResult: Outcome<Uint8Array> = { ok: false, error: { code: "forbidden", message: "private key file path", retryable: false } } as const;
    const keyring = createCredentialKeyring({ async loadMaster() { return loaderResult; } });
    expect(await keyring.resolve({ configuration, version: 1 })).toEqual(denied);
    loaderResult = { ok: true, value: master };
    const oracle = createCredentialKeyring({ async loadMaster() { return { ok: true, value: master }; } });
    expect(await keyring.resolve({ configuration, version: 1 })).toEqual(await oracle.resolve({ configuration, version: 1 }));
  });
});

describe("AES-GCM credential envelope", () => {
  it("opens seeded Unicode secrets exactly and keeps the envelope opaque", async () => {
    const vault = createVault();
    for (const sample of seededSamples()) {
      const binding = { ...reference, version: sample.version };
      const secret = value({ outcome: await vault.seal({ reference: binding, plaintext: sample.plaintext }) });
      expect(JSON.stringify(secret)).not.toContain("fixture-");
      expect(await vault.open({ reference: binding, secret })).toEqual({ ok: true, value: sample.plaintext });
    }
  });

  it("enforces the UTF-8 capacity at the exact byte boundary", async () => {
    const vault = createVault();
    const limit = "é".repeat(32768);
    const secret = value({ outcome: await vault.seal({ reference, plaintext: limit }) });
    expect(await vault.open({ reference, secret })).toEqual({ ok: true, value: limit });
    expect(await vault.seal({ reference, plaintext: limit + "x" })).toEqual(invalid);
  });

  it("preserves a typed key resolution failure before sealing", async () => {
    const vault = createVault({ keyring: { async resolve() {
      return { ...denied, error: { ...denied.error, message: "private key location" } };
    } } });
    expect(await vault.seal({ reference, plaintext: "test-secret" })).toEqual(denied);
  });

  it("refuses a short derived AES key before sealing", async () => {
    const vault = createVault({ keyring: { async resolve() { return { ok: true, value: master.slice(1) }; } } });
    expect(await vault.seal({ reference, plaintext: "test-secret" })).toEqual(unavailable);
  });

  it("refuses an unknown discriminator on otherwise authentic ciphertext", async () => {
    const vault = createVault();
    const secret = value({ outcome: await vault.seal({ reference, plaintext: "test-secret" }) });
    expect(await vault.open({ reference, secret: { ...secret, ciphertext: secret.ciphertext.replace(/^gcm1/, "gcm2") } })).toEqual(denied);
  });

  it("refuses a valid ciphertext with an unexpected fourth payload component", async () => {
    const vault = createVault();
    const secret = value({ outcome: await vault.seal({ reference, plaintext: "test-secret" }) });
    expect(await vault.open({ reference, secret: { ...secret, ciphertext: secret.ciphertext + ".eA" } })).toEqual(denied);
  });

  it("rejects a malformed envelope before treating it as a forbidden binding", async () => {
    const vault = createVault();
    const secret = value({ outcome: await vault.seal({ reference, plaintext: "test-secret" }) });
    expect(await vault.open({ reference, secret: { ...secret, aadDigest: "not-a-digest" } })).toEqual(invalid);
  });

  it("preserves a typed key resolution failure while opening", async () => {
    let result: Outcome<Uint8Array> = { ok: true, value: master };
    const vault = createVault({ keyring: { async resolve(input) {
      expect(input).toEqual({ configuration, version: reference.version });
      return result;
    } } });
    const secret = value({ outcome: await vault.seal({ reference, plaintext: "test-secret" }) });
    result = { ok: false, error: { code: "forbidden", message: "private key location", retryable: false } } as const;
    expect(await vault.open({ reference, secret })).toEqual(denied);
  });

  it("refuses a modified authentication tag and still opens the intact envelope", async () => {
    const vault = createVault();
    const secret = value({ outcome: await vault.seal({ reference, plaintext: "test-secret" }) });
    const parts = secret.ciphertext.split(".");
    const tag = Buffer.from(parts[2], "base64url");
    tag[0] ^= 0x80;
    parts[2] = tag.toString("base64url");
    expect(await vault.open({ reference, secret: { ...secret, ciphertext: parts.join(".") } })).toEqual(denied);
    expect(await vault.open({ reference, secret })).toEqual({ ok: true, value: "test-secret" });
  });

  it("refuses padding even when it decodes to the original tag", async () => {
    const vault = createVault();
    const secret = value({ outcome: await vault.seal({ reference, plaintext: "test-secret" }) });
    const parts = secret.ciphertext.split(".");
    parts[2] += "==";
    expect(await vault.open({ reference, secret: { ...secret, ciphertext: parts.join(".") } })).toEqual(denied);
  });

  it("does not bind identical plaintext to the same ciphertext across separate nonces", async () => {
    const vault = createVault();
    const first = value({ outcome: await vault.seal({ reference, plaintext: "test-secret" }) });
    const second = value({ outcome: await vault.seal({ reference, plaintext: "test-secret" }) });
    expect(second.ciphertext).not.toBe(first.ciphertext);
  });
});
