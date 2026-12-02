import { describe, expect, it } from "vitest";
import { deliveryIdentity, parseDeliveryInput, parseReconciliationInput, parseResolvedDeliveryInput } from "../src/delivery/input.js";
import { mergeDeliveryDiagnostics, validateDeliveryTransition } from "../src/delivery/ledger-rules.js";
import type { ConversionDiagnostics, ConversionDispatchRecord } from "../index.js";
import { event, grant, resolvedEvent, serviceContext } from "./fixtures.js";

const input = { context: serviceContext, event, grant, deliveryId: "durable-delivery" };
const invalid = { ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false } };

function conflict({ message }: { message: string }) {
  return { ok: false, error: { code: "conflict", message, retryable: false } };
}

describe("delivery input contract", () => {
  it("requires a stable delivery ID on durable worker input", () => {
    const { deliveryId, ...withoutId } = input;
    expect(parseDeliveryInput({ input: withoutId })).toEqual(invalid);
    expect(parseDeliveryInput({ input: { ...withoutId, deliveryId } })).toEqual({ ok: true, value: input });
  });

  it("rejects raw identifiers in the durable worker event", () => {
    expect(parseDeliveryInput({ input: { ...input, event: resolvedEvent } })).toEqual(invalid);
  });

  it("round-trips saved receipts without transient identifiers", () => {
    const received = { ...input, receiptId: "receipt-1" };
    expect(parseReconciliationInput({ input: received })).toEqual({ ok: true, value: received });
    expect(parseReconciliationInput({ input: { ...input, event: resolvedEvent } })).toEqual({
      ok: true, value: { ...input, event: resolvedEvent },
    });
  });

  it("rejects a malformed reconciliation receipt", () => {
    expect(parseReconciliationInput({ input: { ...input, receiptId: "" } })).toEqual(invalid);
  });

  it("round-trips matching transient keys independent of order within the 16-entry bound", () => {
    let seed = 0x18ab;
    for (let size = 0; size <= 17; size++) {
      const entries = Array.from({ length: size }, (_, index) => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return ["key_" + index + "_" + seed.toString(16), "value-" + seed] as const;
      });
      const identifiers = Object.fromEntries(entries);
      const identifierDigests = Object.fromEntries(entries.toReversed().map(([key]) => [key, "d".repeat(64)]));
      const resolved = { ...input, event: { ...event, identifiers, identifierDigests } };
      expect(parseResolvedDeliveryInput({ input: resolved })).toEqual(size <= 16 ? { ok: true, value: resolved } : invalid);
    }
  });

  it("rejects different identifier and digest key sets even when their sizes match", () => {
    expect(parseResolvedDeliveryInput({ input: { ...input, event: { ...resolvedEvent, identifiers: { email: "test-value" } } } })).toEqual({
      ok: false, error: { code: "forbidden", message: "Identifier keys do not match committed digests", retryable: false },
    });
  });

  it("keeps identity across retry metadata and digest insertion-order changes", () => {
    const identifierDigests = { click_id: "a".repeat(64), email: "e".repeat(64) };
    const first = { ...input, event: { ...event, identifierDigests } };
    const retried = {
      ...first, deliveryId: "replacement-claim", context: { ...serviceContext, traceId: "retry-trace", correlationId: "retry-correlation" },
      grant: { ...grant, expiresAt: grant.expiresAt + 1, revoked: true },
      event: { ...event, identifierDigests: { email: identifierDigests.email, click_id: identifierDigests.click_id } },
    };
    expect(deliveryIdentity({ input: retried })).toBe(deliveryIdentity({ input: first }));
  });

  it("changes identity when the tenant, grant binding or committed event changes", () => {
    const baseline = deliveryIdentity({ input });
    const alternatives = [
      { ...input, context: { ...serviceContext, scope: { ...serviceContext.scope, ownerId: "other-owner" } } },
      { ...input, context: { ...serviceContext, scope: { ...serviceContext.scope, workspaceId: "other-workspace" } } },
      ...[{ grantId: "new-grant" }, { connectionId: "new-connection" }, { accountId: "new-account" }, { payloadSchema: "new.schema" }]
        .map(change => ({ ...input, grant: { ...grant, ...change } })),
      { ...input, event: { ...event, orderRef: "new-order" } },
      { ...input, event: { ...event, identifierDigests: { click_id: "e".repeat(64) } } },
    ];
    for (const alternative of alternatives) expect(deliveryIdentity({ input: alternative })).not.toBe(baseline);
  });
});

const claim: ConversionDispatchRecord = {
  deliveryId: input.deliveryId, identity: "a".repeat(64), subjectId: event.subjectId,
  eventId: event.eventId, recordedAt: 300, status: "dispatching",
};
const delivered: ConversionDispatchRecord = { ...claim, status: "delivered", receiptId: "receipt-1", recordedAt: 301 };

describe("ledger transition contract", () => {
  it("refuses settlement when the initial claim is missing", () => {
    expect(validateDeliveryTransition({ record: delivered })).toEqual(conflict({ message: "Delivery claim is missing" }));
  });

  it("refuses a change to any bound identity field", () => {
    for (const change of [{ identity: "b".repeat(64) }, { subjectId: "other-subject" }, { eventId: "other-event" }]) {
      expect(validateDeliveryTransition({ previous: claim, record: { ...delivered, ...change } }))
        .toEqual(conflict({ message: "Delivery identity changed" }));
    }
  });

  it("treats saved not-sent evidence as final", () => {
    const previous: ConversionDispatchRecord = { ...claim, status: "not_sent", reason: "forbidden" };
    expect(validateDeliveryTransition({ previous, record: delivered })).toEqual(conflict({ message: "Not-sent evidence is final" }));
  });

  it("requires a reason exactly when the outcome is not sent", () => {
    const message = "Not-sent reason is required only for not-sent evidence";
    expect(validateDeliveryTransition({ previous: claim, record: { ...claim, status: "not_sent" } })).toEqual(conflict({ message }));
    expect(validateDeliveryTransition({ previous: claim, record: { ...delivered, reason: "forbidden" } })).toEqual(conflict({ message }));
    expect(validateDeliveryTransition({ previous: claim, record: { ...claim, status: "not_sent", reason: "forbidden" } })).toEqual({ ok: true, value: undefined });
  });

  it("keeps the original receipt across later evidence", () => {
    for (const receiptId of [undefined, "different-receipt"]) {
      expect(validateDeliveryTransition({ previous: delivered, record: { ...delivered, receiptId, recordedAt: 302 } }))
        .toEqual(conflict({ message: "Delivery receipt cannot change" }));
    }
  });

  it("rejects regression from delivered to unknown even when the receipt stays the same", () => {
    expect(validateDeliveryTransition({ previous: delivered, record: { ...delivered, status: "unknown", recordedAt: 302 } }))
      .toEqual(conflict({ message: "Delivered evidence cannot regress" }));
  });

  it("rejects a second dispatching record after a claim", () => {
    expect(validateDeliveryTransition({ previous: claim, record: { ...claim, recordedAt: 301 } }))
      .toEqual(conflict({ message: "Invalid delivery transition" }));
  });

  it("allows equal-time evidence but rejects a backward timestamp", () => {
    expect(validateDeliveryTransition({ previous: claim, record: { ...delivered, recordedAt: 299 } }))
      .toEqual(conflict({ message: "Invalid delivery transition" }));
    expect(validateDeliveryTransition({ previous: claim, record: { ...delivered, recordedAt: 300 } }))
      .toEqual({ ok: true, value: undefined });
  });
});

describe("ledger diagnostics contract", () => {
  it("returns the available observation unchanged when its counterpart is absent", () => {
    const observation = { accepted: null, processed: false, attributed: true, observedAt: 100 };
    expect(mergeDeliveryDiagnostics({})).toBeUndefined();
    expect(mergeDeliveryDiagnostics({ before: observation })).toEqual(observation);
    expect(mergeDeliveryDiagnostics({ after: observation })).toEqual(observation);
  });

  it("merges seeded tri-state observations per stage and preserves the latest timestamp", () => {
    let seed = 0x8719;
    const states = [null, false, true] as const;
    const stages = ["accepted", "processed", "attributed"] as const;
    const sample = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return states[seed % states.length]!;
    };
    for (let index = 0; index < 96; index++) {
      const before: ConversionDiagnostics = { accepted: sample(), processed: sample(), attributed: sample(), observedAt: 300 };
      const after: ConversionDiagnostics = { accepted: sample(), processed: sample(), attributed: sample(), observedAt: 299 + index % 3 };
      const byTime = [before, after].sort((left, right) => left.observedAt - right.observedAt);
      const expected = Object.fromEntries(stages.map(stage => {
        const evidence = byTime.map(observation => observation[stage]).filter(value => value !== null);
        return [stage, evidence.includes(true) ? true : evidence.at(-1) ?? null];
      }));
      expect(mergeDeliveryDiagnostics({ before, after })).toEqual({ ...expected, observedAt: byTime[1]!.observedAt });
    }
  });
});
