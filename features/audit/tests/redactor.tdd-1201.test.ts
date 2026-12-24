import { describe, expect, it } from "vitest";
import { createJiniAuditRedactor, createMemoryAuditRedactor } from "../index.js";
import type { AuditEntry } from "../index.js";
import { context, entry } from "./fixtures.js";

const forbidden = { ok: false, error: { code: "forbidden", message: "Audit forbidden", retryable: false } };
const credentialReference = "fixture-known-token";

function jiniRedactor(required: ReadonlyMap<string, string>) {
  return createJiniAuditRedactor({ scrubber: { redact({ text }) {
    const replacement = required.get(text);
    if (replacement === undefined) throw new Error("Unexpected scrubber input");
    return replacement;
  } } });
}

function approvalEntry(required: { tokenId: string }): AuditEntry {
  return entry({ kind: "approval", approval: {
    response: { cardId: "card-1", operationId: "operation-1", argumentsDigest: "a".repeat(64), choice: "allow" },
    approver: { kind: "local_token", ownerId: "owner-1", deviceId: "device-1", tokenId: required.tokenId },
  } });
}

describe("audit redactor contract", () => {
  it("R01 withholds every reference across seeded collection sizes and successive reads", async () => {
    const redactor = jiniRedactor(new Map([["operation-1", "operation-1"], ["audit-1", "audit-1"]]));
    let seed = 1201;
    const references = [
      "opaque-reference",
      "Bearer fixture-bearer",
      "access_token=fixture-access",
      JSON.stringify({ auth: { api_key: "fixture-key" } }),
    ];
    const sizes = [0, 1, 64, ...Array.from({ length: 24 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 16) % 65;
    })];
    for (const size of sizes) {
      const original = entry({ kind: "correction", correctionOf: "audit-1", references: Array.from(
        { length: size }, (_, index) => references[index % references.length],
      ) });
      const snapshot = structuredClone(original);
      expect(await redactor.redact({ context: context(), entry: original })).toStrictEqual({
        ok: true, value: { ...snapshot, references: Array<string>(size).fill("[redacted]") },
      });
      expect(original).toStrictEqual(snapshot);
    }
  });

  it("R02 rejects an opaque operation ID recognized as a credential", async () => {
    const redactor = jiniRedactor(new Map([[credentialReference, "[redacted]"]]));
    expect(await redactor.redact({ context: context(), entry: entry({ operationId: credentialReference }) }))
      .toStrictEqual(forbidden);
  });

  it("R03 rejects a payload-shaped operation ID even when the scrubber leaves it unchanged", async () => {
    const operationId = "Bearer fixture-token";
    const redactor = jiniRedactor(new Map([[operationId, operationId]]));
    expect(await redactor.redact({ context: context(), entry: entry({ operationId }) })).toStrictEqual(forbidden);
  });

  it("R04 rejects a correction target recognized as a credential without rewriting lineage", async () => {
    const redactor = jiniRedactor(new Map([["operation-1", "operation-1"], [credentialReference, "[redacted]"]]));
    const original = entry({ kind: "correction", correctionOf: credentialReference });
    expect(await redactor.redact({ context: context(), entry: original })).toStrictEqual(forbidden);
  });

  it("R05 returns a sanitized scrubber failure and accepts an explicit retry", async () => {
    let available = false;
    const redactor = createJiniAuditRedactor({ scrubber: { redact({ text }) {
      if (text !== "operation-1") throw new Error("Unexpected scrubber input");
      if (!available) throw new Error("Bearer fixture-token", { cause: { auth: { access_token: "fixture-access" } } });
      return text;
    } } });
    const input = { context: context(), entry: entry() };
    expect(await redactor.redact(input))
      .toStrictEqual({ ok: false, error: { code: "unavailable", message: "Audit unavailable", retryable: false, cause: "Error" } });
    available = true;
    expect(await redactor.redact(input))
      .toStrictEqual({ ok: true, value: entry({ references: ["[redacted]"] }) });
  });

  it("R06 returns the typed cancellation for an already aborted Jini request", async () => {
    const redactor = jiniRedactor(new Map([["operation-1", "operation-1"]]));
    expect(await redactor.redact({ context: context(), entry: entry() }, { signal: AbortSignal.abort() }))
      .toStrictEqual({ ok: false, error: { code: "cancelled", message: "Audit cancelled", retryable: false } });
  });

  it("R07 withholds conservative correction references while retaining its lineage", async () => {
    const original = entry({ kind: "correction", correctionOf: "audit-1", references: ["Bearer fixture-token", "access_token=fixture"] });
    expect(await createMemoryAuditRedactor({}).redact({ context: context(), entry: original })).toStrictEqual({
      ok: true, value: entry({ kind: "correction", correctionOf: "audit-1", references: ["[redacted]", "[redacted]"] }),
    });
  });

  it("R08 rejects a payload-shaped operation ID at the conservative boundary", async () => {
    const original = entry({ operationId: "access_token=fixture" });
    expect(await createMemoryAuditRedactor({}).redact({ context: context(), entry: original })).toStrictEqual(forbidden);
  });

  it("R09 rejects a payload-shaped correction target at the conservative boundary", async () => {
    const original = entry({ kind: "correction", correctionOf: "Bearer fixture-token" });
    expect(await createMemoryAuditRedactor({}).redact({ context: context(), entry: original })).toStrictEqual(forbidden);
  });

  it("R10 rejects an unmodeled credential key nested in approval evidence", async () => {
    const original = approvalEntry({ tokenId: "reference-1" });
    Object.assign(original.approval!.approver, { access_token: "fixture-secret" });
    expect(await createMemoryAuditRedactor({}).redact({ context: context(), entry: original })).toStrictEqual({
      ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false },
    });
  });

  // Regression: Jini redaction checks nested approval card and approver references and fails closed on a recognized credential.
  it("R11 rejects a credential in a nested approval token reference", async () => {
    const redactor = jiniRedactor(new Map([
      ["operation-1", "operation-1"], ["card-1", "card-1"], ["owner-1", "owner-1"], ["device-1", "device-1"],
      [credentialReference, "[redacted]"],
    ]));
    const original = approvalEntry({ tokenId: credentialReference });
    expect(await redactor.redact({ context: context(), entry: original })).toStrictEqual(forbidden);
  });
});
