import { expect, it } from "vitest";
import { dispatchDecision } from "../index.js";
import type { DispatchInput } from "../index.js";
import { consent, subject } from "./fixtures.js";

it("rechecks changing erasure on a noncanonical member before sharing a conversion", () => {
  const alias = { ...subject, subjectId: "previous-identity" };
  const initial: DispatchInput = {
    subject, now: 50,
    lineage: [{ subject: alias, erasure: "none" }, { subject, erasure: "none" }],
    action: { kind: "conversion_sharing", destinationId: "meta", purpose: "signup" },
    policy: { consents: [consent], suppressions: [], holdout: false },
  };
  expect(dispatchDecision(initial)).toEqual({ allowed: true });
  expect(dispatchDecision({ ...initial, lineage: [{ subject: alias, erasure: "erased" }, initial.lineage[1]] }))
    .toEqual({ allowed: false, reason: "erased" });
});

it("denies dispatch after the durable processing marker's recorded window", () => {
  const input: DispatchInput = {
    subject, now: 50, lineage: [{ subject, erasure: "none" }],
    action: { kind: "conversion_sharing", destinationId: "meta", purpose: "signup" },
    policy: { consents: [consent], suppressions: [{ channel: "om.processing", start: 1, end: 2 }], holdout: false },
  };
  expect(dispatchDecision(input)).toEqual({ allowed: false, reason: "suppressed" });
});
