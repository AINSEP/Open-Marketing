import { describe, expect, it } from "vitest";
import { createMemoryAuditObserver, createMemoryAuditRepo, createSqlAuditRepo } from "../index.js";
import { allocateReceipt } from "../src/repository-rules.js";
import { context, dependencies, entry, value } from "./fixtures.js";
import { sqliteHarness } from "./sqlite-fixture.js";

const invalidCorrection = { ok: false, error: { code: "invalid_input", message: "Audit invalid_input", retryable: false } };
const invalidReceipt = { ok: false, error: { code: "protocol_mismatch", message: "Audit protocol_mismatch", retryable: false } };

describe("audit repository rules", () => {
  it("P01 keeps evidence separate for seeded scope tuples that would collide under delimiter concatenation", async () => {
    const repo = createMemoryAuditRepo(dependencies());
    let seed = 1201;
    for (let index = 0; index < 16; index += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const owner = `owner-${index}`;
      const middle = `segment-${seed.toString(36)}`;
      const left = context({ scope: { ownerId: `${owner}:${middle}`, workspaceId: "ws" }, principal: { kind: "owner", ownerId: `${owner}:${middle}` } });
      const right = context({ scope: { ownerId: owner, workspaceId: `${middle}:ws` }, principal: { kind: "owner", ownerId: owner } });
      const intent = entry({ references: [`intent-${middle}`] });
      const outcome = entry({ kind: "outcome", references: [`outcome-${middle}`] });
      value({ outcome: await repo.append({ context: left, entry: intent }) });
      value({ outcome: await repo.append({ context: right, entry: outcome }) });
      expect(await repo.list({ context: left, query: { limit: 2 } }))
        .toStrictEqual({ ok: true, value: { items: [intent], cursor: null } });
      expect(await repo.list({ context: right, query: { limit: 2 } }))
        .toStrictEqual({ ok: true, value: { items: [outcome], cursor: null } });
    }
  });

  it("P02 appends an unlinked intent without requiring a correction target", async () => {
    const repo = createMemoryAuditRepo(dependencies());
    expect(await repo.append({ context: context(), entry: entry() }))
      .toStrictEqual({ ok: true, value: { entryId: "audit-1", recordedAt: 1234 } });
    expect(await repo.list({ context: context(), query: { limit: 10 } }))
      .toStrictEqual({ ok: true, value: { items: [entry()], cursor: null } });
  });

  it("P03 rejects a missing target and retains both records when the correction is retried after the target exists", async () => {
    const repo = createMemoryAuditRepo(dependencies());
    const correction = entry({ kind: "correction", correctionOf: "audit-1", argumentsDigest: "b".repeat(64) });
    expect(await repo.append({ context: context(), entry: correction })).toStrictEqual(invalidCorrection);
    expect(value({ outcome: await repo.append({ context: context(), entry: entry() }) }))
      .toStrictEqual({ entryId: "audit-1", recordedAt: 1234 });
    expect(await repo.append({ context: context(), entry: correction }))
      .toStrictEqual({ ok: true, value: { entryId: "audit-2", recordedAt: 1234 } });
    expect(await repo.list({ context: context(), query: { limit: 10 } }))
      .toStrictEqual({ ok: true, value: { items: [entry(), correction], cursor: null } });
  });

  it("P04 rejects a correction in a different operation and preserves the original evidence", async () => {
    const repo = createMemoryAuditRepo(dependencies());
    const receipt = value({ outcome: await repo.append({ context: context(), entry: entry() }) });
    const correction = entry({ kind: "correction", correctionOf: receipt.entryId, operationId: "operation-2" });
    expect(await repo.append({ context: context(), entry: correction })).toStrictEqual(invalidCorrection);
    expect(await repo.list({ context: context(), query: { limit: 10 } }))
      .toStrictEqual({ ok: true, value: { items: [entry()], cursor: null } });
  });

  it.each(["memory", "SQLite"])("P05 retains both scope histories after a cross-scope correction in %s", async backend => {
    const fixture = backend === "SQLite" ? sqliteHarness() : undefined;
    const repo = fixture
      ? createSqlAuditRepo({ ...dependencies(), db: fixture.db, observer: createMemoryAuditObserver({}) })
      : createMemoryAuditRepo(dependencies());
    try {
      const other = context({ scope: { ownerId: "owner-1", workspaceId: "workspace-2" } });
      const receipt = value({ outcome: await repo.append({ context: context(), entry: entry() }) });
      const otherEntry = entry({ kind: "outcome" });
      value({ outcome: await repo.append({ context: other, entry: otherEntry }) });
      const correction = entry({ kind: "correction", correctionOf: receipt.entryId });
      expect(await repo.append({ context: other, entry: correction })).toStrictEqual(invalidCorrection);
      expect(await repo.list({ context: other, query: { limit: 10 } }))
        .toStrictEqual({ ok: true, value: { items: [otherEntry], cursor: null } });
      expect(await repo.list({ context: context(), query: { limit: 10 } }))
        .toStrictEqual({ ok: true, value: { items: [entry()], cursor: null } });
    } finally { fixture?.native.close(); }
  });

  it("P06 allocates exact receipts across seeded epochs and the inclusive timestamp endpoints", () => {
    let seed = 1201;
    const times = [0, Number.MAX_SAFE_INTEGER, ...Array.from({ length: 24 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    })];
    const { ids } = dependencies();
    for (const [index, time] of times.entries()) {
      expect(allocateReceipt({ ids, clock: { now: () => time } }))
        .toStrictEqual({ ok: true, value: { entryId: `audit-${index + 1}`, recordedAt: time } });
    }
  });

  it("P07 rejects invalid epochs and returns a valid receipt on the next allocation", () => {
    let seed = 1201;
    const times = [Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, ...Array.from({ length: 16 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return -(seed + 0.5);
    })];
    const { ids } = dependencies();
    for (const time of times) expect(allocateReceipt({ ids, clock: { now: () => time } })).toStrictEqual(invalidReceipt);
    expect(allocateReceipt({ ids, clock: { now: () => 1201 } })).toStrictEqual({
      ok: true, value: { entryId: `audit-${times.length + 1}`, recordedAt: 1201 },
    });
  });

  it("P08 rejects a credential-shaped allocated ID without changing committed evidence", async () => {
    const ports = dependencies();
    const repo = createMemoryAuditRepo({
      clock: ports.clock, ids: { next() { return ports.ids.next({}) === "audit-1" ? "audit-1" : "Bearer fixture-token"; } },
    });
    value({ outcome: await repo.append({ context: context(), entry: entry() }) });
    expect(await repo.append({ context: context(), entry: entry({ kind: "outcome" }) })).toStrictEqual(invalidReceipt);
    expect(await repo.list({ context: context(), query: { limit: 10 } }))
      .toStrictEqual({ ok: true, value: { items: [entry()], cursor: null } });
  });

  it("P09 reports an allocator exception and commits exactly the next explicit retry", async () => {
    const ports = dependencies();
    let available = false;
    const repo = createMemoryAuditRepo({ ids: ports.ids, clock: { now() {
      if (!available) throw new Error("Fixture clock unavailable");
      return 1234;
    } } });
    expect(await repo.append({ context: context(), entry: entry() }))
      .toStrictEqual({ ok: false, error: { code: "unavailable", message: "Audit unavailable", retryable: false, cause: "Error" } });
    available = true;
    expect(await repo.append({ context: context(), entry: entry() }))
      .toStrictEqual({ ok: true, value: { entryId: "audit-2", recordedAt: 1234 } });
    expect(await repo.list({ context: context(), query: { limit: 10 } }))
      .toStrictEqual({ ok: true, value: { items: [entry()], cursor: null } });
  });

  it("P10 retains the original evidence when another scope tries to append at capacity much later", async () => {
    const { ids } = dependencies();
    let time = 0;
    const repo = createMemoryAuditRepo({ ids, clock: { now: () => time } }, { maxEntries: 2 });
    const prior = [entry(), entry({ kind: "dispatch" })];
    for (const record of prior) value({ outcome: await repo.append({ context: context(), entry: record }) });
    time = Number.MAX_SAFE_INTEGER;
    const other = context({ scope: { ownerId: "owner-1", workspaceId: "workspace-2" } });
    expect(await repo.append({ context: other, entry: entry({ kind: "outcome" }) })).toStrictEqual({
      ok: false, error: { code: "limit_exceeded", message: "Audit limit_exceeded", retryable: false },
    });
    expect(await repo.list({ context: context(), query: { limit: 10 } }))
      .toStrictEqual({ ok: true, value: { items: prior, cursor: null } });
    expect(await repo.list({ context: other, query: { limit: 10 } }))
      .toStrictEqual({ ok: true, value: { items: [], cursor: null } });
  });
});
