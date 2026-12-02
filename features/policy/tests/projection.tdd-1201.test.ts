import { expect, it } from "vitest";
import type { PolicyEvidence } from "../index.js";
import { checkAppend, projectSnapshot, rootsFor } from "../src/projection.js";
import { context, grant, merge, withdrawal } from "./fixtures.js";

function link(required: { from: string; to: string }): typeof merge {
  return { ...merge, id: "merge-" + required.from, subjectId: required.from, target: { scope: context.scope, subjectId: required.to } };
}

it("resolves every alias even when a suffix has already been memoized", () => {
  let seed = 1201;
  for (let sample = 0; sample < 32; sample += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const length = 2 + seed % 20;
    const aliases = Array.from({ length }, (_, index) => "alias-" + index);
    const links = aliases.map((from, index) => link({ from, to: aliases[index + 1] ?? "canonical" }));
    const expected = new Map(aliases.map(alias => [alias, "canonical"]));
    expect(rootsFor({ evidence: links })).toEqual({ ok: true, value: expected });
    expect(rootsFor({ evidence: links.toReversed() })).toEqual({ ok: true, value: expected });
  }
});

it("returns conflict when cyclic evidence cannot be projected", () => {
  const evidence = [link({ from: "subject", to: "alias" }), link({ from: "alias", to: "subject" })];
  expect(projectSnapshot({ subjectId: "subject", evidence })).toEqual({
    ok: false, error: { code: "conflict", message: "Identity merge cycle", retryable: false },
  });
});

it("keeps a merged withdrawal and suppression while excluding unrelated evidence", () => {
  const suppression = { channel: "email", start: 5, end: 100 };
  const evidence: PolicyEvidence[] = [
    grant, { ...withdrawal, subjectId: "alias" },
    { id: "suppressed", scope: context.scope, subjectId: "alias", recordedAt: 21, sourceId: "ingress", kind: "suppression", suppression },
    { ...grant, id: "unrelated", subjectId: "other", consent: { ...grant.consent, target: "other-destination" } },
    link({ from: "alias", to: "subject" }),
  ];
  const expected = { ok: true, value: { consents: [grant.consent, withdrawal.consent], suppressions: [suppression], holdout: false } };
  expect(projectSnapshot({ subjectId: "alias", evidence })).toEqual(expected);
  expect(projectSnapshot({ subjectId: "subject", evidence })).toEqual(expected);
});

it("returns detached evidence for exact replay at capacity", () => {
  const saved = structuredClone(grant);
  const replay = checkAppend({ evidence: structuredClone(saved), existing: [saved], maxEvidence: 1 });
  if (!replay.ok || !replay.value || replay.value.kind !== "consent") throw new Error("Exact replay did not return the saved consent");
  Object.assign(replay.value.consent, { target: "replacement" });
  expect(saved).toEqual(grant);
  expect(checkAppend({ evidence: grant, existing: [saved], maxEvidence: 1 })).toEqual({ ok: true, value: grant });
});
