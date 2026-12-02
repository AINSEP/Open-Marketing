import { expect, it } from "vitest";
import { createMemoryMeasureRepo } from "../index.js";
import type { PlatformMetricSnapshot } from "../index.js";
import { snapshotIdentity, validateLineage } from "../src/reporting/snapshot-rules.js";
import { context, scope, snapshot } from "./fixtures.js";

const restatement = {
  ...snapshot, snapshotId: "snapshot-2", restatementOf: snapshot.snapshotId,
  spend: { ...snapshot.spend, minorUnits: 1775 },
};

it("keeps the same identity across key order and a JSON round-trip with absent lineage", () => {
  let seed = 27;
  for (let index = 0; index < 24; index++) {
    seed = (seed * 48271) % 2147483647;
    const parent = { ...snapshot, restatementOf: undefined, spend: { currency: "USD", minorUnits: seed } };
    const reordered = Object.fromEntries(Object.entries(parent).reverse());
    reordered.spend = { minorUnits: seed, currency: "USD" };
    const roundTrip = JSON.parse(JSON.stringify(reordered)) as PlatformMetricSnapshot;
    expect(snapshotIdentity({ snapshot: roundTrip })).toBe(snapshotIdentity({ snapshot: parent }));
  }
});

it("binds each material value including the restatement parent to immutable snapshot identity", () => {
  const alternatives: Partial<PlatformMetricSnapshot>[] = [
    { snapshotId: "other" }, { accountId: "other" }, { window: { ...snapshot.window, start: 101 } },
    { window: { ...snapshot.window, end: 201 } }, { spend: { ...snapshot.spend, minorUnits: 601 } },
    { spend: { ...snapshot.spend, currency: "EUR" } }, { timezone: "UTC" },
    { attributionWindow: "7d_view" }, { retrievedAt: 301 }, { restatementOf: "prior" },
  ];
  const original = snapshotIdentity({ snapshot });
  for (const alternative of alternatives) expect(snapshotIdentity({ snapshot: { ...snapshot, ...alternative } })).not.toBe(original);
});

it("accepts corrected spend at the same retrieval instant as its parent", () => {
  expect(validateLineage({ parent: snapshot, snapshot: restatement })).toEqual({ ok: true, value: undefined });
});

it("rejects a restatement that crosses account, currency or timezone", () => {
  const changes = [{ accountId: "other" }, { spend: { ...restatement.spend, currency: "EUR" } }, { timezone: "UTC" }];
  for (const change of changes) {
    expect(validateLineage({ parent: snapshot, snapshot: { ...restatement, ...change } })).toEqual({
      ok: false, error: { code: "conflict", message: "Restatement dimensions differ", retryable: false },
    });
  }
});

it("rejects a changed attribution window or either calendar boundary in a restatement", () => {
  const changes = [
    { attributionWindow: "7d_view" }, { window: { ...snapshot.window, start: 101 } }, { window: { ...snapshot.window, end: 201 } },
  ];
  for (const change of changes) {
    expect(validateLineage({ parent: snapshot, snapshot: { ...restatement, ...change } })).toEqual({
      ok: false, error: { code: "conflict", message: "Restatement window differs", retryable: false },
    });
  }
});

it("keeps the parent after a retrograde restatement and appends the corrected retry", async () => {
  const repo = createMemoryMeasureRepo({});
  expect(await repo.appendSnapshot({ context, snapshot })).toEqual({ ok: true, value: snapshot });
  expect(await repo.appendSnapshot({ context, snapshot: { ...restatement, retrievedAt: 299 } })).toEqual({
    ok: false, error: { code: "invalid_input", message: "Restatement predates its parent", retryable: false },
  });
  expect(repo.inspect({ scope }).snapshots).toEqual([snapshot]);
  expect(await repo.appendSnapshot({ context, snapshot: restatement })).toEqual({ ok: true, value: restatement });
  expect(repo.inspect({ scope }).snapshots).toEqual([snapshot, restatement]);
});
