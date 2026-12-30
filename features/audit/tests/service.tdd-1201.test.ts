import { isDeepStrictEqual } from "node:util";
import { describe, expect, it, vi } from "vitest";
import type { AppError, Outcome } from "@open-marketing/contracts";
import type { AuditEntry, AuditPage, AuditQuery, AuditRedactorPort, AuditRepoPort } from "../index.js";
import { createAuditService, createMemoryAuditObserver, createMemoryAuditRedactor, createMemoryAuditRepo } from "../index.js";
import { context, dependencies, entry, value } from "./fixtures.js";

const invalidInput = { ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false } };

function failure(required: { code: AppError["code"] }) {
  return { ok: false as const, error: { code: required.code, message: `Audit ${required.code}`, retryable: false } };
}

/** A port that threw: the caller also gets the safe error class, never the thrown details. */
function thrownFailure() {
  return { ok: false as const, error: { ...failure({ code: "unavailable" }).error, cause: "Error" as const } };
}

function fixture(required: { repo?: AuditRepoPort; redactor?: AuditRedactorPort } = {}) {
  const repo = required.repo ?? createMemoryAuditRepo(dependencies());
  const redactor = required.redactor ?? createMemoryAuditRedactor({});
  const observer = createMemoryAuditObserver({});
  return { repo, observer, audit: createAuditService({ repo, redactor }, { observer }) };
}

function scriptedRead(required: {
  query: AuditQuery;
  list: AuditRepoPort["list"];
}): AuditRepoPort {
  const repo = createMemoryAuditRepo(dependencies());
  return { ...repo, async list(input, options) {
    const expected = { context: context(), query: required.query };
    if (!isDeepStrictEqual(input, expected)) return failure({ code: "invalid_input" });
    return required.list(input, options);
  } };
}

function replyPage(required: { query: AuditQuery; result: Outcome<AuditPage> }) {
  return scriptedRead({ query: required.query, async list() { return required.result; } });
}

function protectedEntry(required: { kind: "intent" | "approval" | "correction" }): AuditEntry {
  if (required.kind === "correction") return entry({ kind: "correction", correctionOf: "audit-1" });
  if (required.kind === "approval") return entry({ kind: "approval", approval: {
    response: { cardId: "card-1", operationId: "operation-1", argumentsDigest: "a".repeat(64), choice: "allow" },
    approver: { kind: "jini_user", userId: "user-1" },
  } });
  return entry();
}

describe("audit service record", () => {
  it("S01 returns the allocated receipt once the repository commits the exact evidence", async () => {
    const committed = createMemoryAuditRepo(dependencies());
    const release = Promise.withResolvers<void>();
    const repo: AuditRepoPort = { ...committed, async append(input, options) {
      await release.promise;
      return committed.append(input, options);
    } };
    const audit = createAuditService({ repo, redactor: createMemoryAuditRedactor({}) });
    const original = entry({ references: ["sealed-evidence-1"], kind: "dispatch" });
    const pending = audit.record({ context: context(), entry: original });
    expect(await Promise.race([pending, Promise.resolve("waiting for commit")])).toBe("waiting for commit");
    expect(await committed.list({ context: context(), query: { limit: 1 } }))
      .toStrictEqual({ ok: true, value: { items: [], cursor: null } });
    release.resolve();
    expect(await pending).toStrictEqual({ ok: true, value: { entryId: "audit-1", recordedAt: 1234 } });
    expect(await committed.list({ context: context(), query: { limit: 1 } }))
      .toStrictEqual({ ok: true, value: { items: [original], cursor: null } });
  });

  it("S02 rejects an invalid record and leaves previous evidence intact", async () => {
    const { repo, audit } = fixture();
    value({ outcome: await audit.record({ context: context(), entry: entry() }) });
    const invalid = Object.assign(entry(), { metadata: { credentials: { api_key: "fixture" } } });
    expect(await audit.record({ context: context(), entry: invalid })).toStrictEqual(invalidInput);
    expect(await repo.list({ context: context(), query: { limit: 5 } }))
      .toStrictEqual({ ok: true, value: { items: [entry()], cursor: null } });
  });

  it("S04 sanitizes a thrown append error before an explicit retry commits the record", async () => {
    const committed = createMemoryAuditRepo(dependencies());
    let available = false;
    const repo: AuditRepoPort = { ...committed, async append(input, options) {
      expect(input).toStrictEqual({ context: context(), entry: entry() });
      if (!available) throw new Error("Bearer fixture-token", { cause: { headers: { api_key: "fixture" } } });
      return committed.append(input, options);
    } };
    const { audit } = fixture({ repo });
    expect(await audit.record({ context: context(), entry: entry() })).toStrictEqual({ ok: false, error: { code: "unavailable", message: "Audit unavailable", retryable: false, cause: "Error" } });
    available = true;
    expect(await audit.record({ context: context(), entry: entry() }))
      .toStrictEqual({ ok: true, value: { entryId: "audit-1", recordedAt: 1234 } });
    expect(await committed.list({ context: context(), query: { limit: 2 } }))
      .toStrictEqual({ ok: true, value: { items: [entry()], cursor: null } });
  });

  it("S05 preserves a typed append failure code while withholding the adapter message", async () => {
    const committed = createMemoryAuditRepo(dependencies());
    const repo: AuditRepoPort = { ...committed, async append(input) {
      expect(input).toStrictEqual({ context: context(), entry: entry() });
      return { ok: false, error: { code: "conflict", message: "Bearer fixture-token; access_token=fixture", retryable: true } };
    } };
    const { audit } = fixture({ repo });
    expect(await audit.record({ context: context(), entry: entry() })).toStrictEqual(failure({ code: "conflict" }));
  });

  it("S06 rejects a malformed successful receipt from a matching append request", async () => {
    const committed = createMemoryAuditRepo(dependencies());
    const repo: AuditRepoPort = { ...committed, async append(input) {
      expect(input).toStrictEqual({ context: context(), entry: entry() });
      return { ok: true, value: { entryId: "Bearer fixture-token", recordedAt: 1234 } };
    } };
    const { audit } = fixture({ repo });
    expect(await audit.record({ context: context(), entry: entry() })).toStrictEqual(failure({ code: "protocol_mismatch" }));
  });

  it("S07 keeps the original observation IDs when the append adapter changes its input context", async () => {
    const committed = createMemoryAuditRepo(dependencies());
    const repo: AuditRepoPort = { ...committed, async append(input, options) {
      expect(input.context).toStrictEqual(context());
      const receipt = await committed.append(input, options);
      Object.assign(input.context, { traceId: "replacement-trace", correlationId: "replacement-correlation" });
      return receipt;
    } };
    const { audit, observer } = fixture({ repo });
    value({ outcome: await audit.record({ context: context(), entry: entry() }) });
    expect(observer.events({})).toStrictEqual([{
      operation: "audit.record", outcome: "ok", correlationId: "correlation-1", traceId: "trace-1", runId: "run-1",
    }]);
  });

  it("S08 uses the original record context when the caller changes it during the append", async () => {
    const committed = createMemoryAuditRepo(dependencies());
    const release = Promise.withResolvers<void>();
    const repo: AuditRepoPort = { ...committed, async append(input, options) {
      await release.promise;
      return committed.append(input, options);
    } };
    const { audit, observer } = fixture({ repo });
    const input = { context: context(), entry: entry() };
    const pending = audit.record(input);
    Object.assign(input.context, { traceId: "new-trace" });
    release.resolve();
    value({ outcome: await pending });
    expect(observer.events({})).toStrictEqual([{
      operation: "audit.record", outcome: "ok", correlationId: "correlation-1", traceId: "trace-1", runId: "run-1",
    }]);
  });
  it("S29 forwards cancellation to a pending append and leaves no committed evidence", async () => {
    const committed = createMemoryAuditRepo(dependencies());
    const controller = new AbortController();
    const repo: AuditRepoPort = { ...committed, async append(input, options) {
      if (!options?.signal) return committed.append(input, options);
      await new Promise<void>(resolve => options.signal!.addEventListener("abort", () => resolve(), { once: true }));
      return committed.append(input, options);
    } };
    const { audit } = fixture({ repo });
    const pending = audit.record({ context: context(), entry: entry() }, { signal: controller.signal });
    controller.abort();
    expect(await pending).toStrictEqual(failure({ code: "cancelled" }));
    expect(await committed.list({ context: context(), query: { limit: 1 } }))
      .toStrictEqual({ ok: true, value: { items: [], cursor: null } });
  });

  it("S32 leaves one durable record when its commit acknowledgment is uncertain", async () => {
    const committed = createMemoryAuditRepo(dependencies());
    const repo: AuditRepoPort = { ...committed, async append(input, options) {
      value({ outcome: await committed.append(input, options) });
      throw new Error("Fixture lost the commit acknowledgment");
    } };
    const { audit } = fixture({ repo });
    const original = entry({ kind: "outcome" });
    expect(await audit.record({ context: context(), entry: original })).toStrictEqual(thrownFailure());
    expect(await committed.list({ context: context(), query: { limit: 3 } }))
      .toStrictEqual({ ok: true, value: { items: [original], cursor: null } });
  });
});

describe("audit service list", () => {
  it("S03 returns cancellation before reading or observing an already-aborted request", async () => {
    const { repo, audit, observer } = fixture();
    value({ outcome: await repo.append({ context: context(), entry: entry() }) });
    expect(await audit.list({ context: context(), query: { limit: 1 } }, { signal: AbortSignal.abort() }))
      .toStrictEqual(failure({ code: "cancelled" }));
    expect(observer.events({})).toStrictEqual([]);
  });

  it("S09 rejects a page that exceeds the requested bound", async () => {
    const query = { limit: 1 };
    const repo = replyPage({ query, result: { ok: true, value: { items: [entry(), entry({ kind: "dispatch" })], cursor: null } } });
    expect(await fixture({ repo }).audit.list({ context: context(), query }))
      .toStrictEqual(failure({ code: "protocol_mismatch" }));
  });

  it("S10 rejects a continuation that repeats the input cursor", async () => {
    const query = { limit: 1, cursor: "audit-1" };
    const repo = replyPage({ query, result: { ok: true, value: { items: [entry()], cursor: "audit-1" } } });
    expect(await fixture({ repo }).audit.list({ context: context(), query }))
      .toStrictEqual(failure({ code: "protocol_mismatch" }));
  });

  it("S11 round-trips a seeded filtered history through changing page sizes with redacted evidence", async () => {
    const { audit } = fixture();
    const entries: AuditEntry[] = [];
    let seed = 1201;
    for (let index = 0; index < 23; index += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const original = entry({
        operationId: seed % 3 === 0 ? "other-operation" : "operation-1",
        argumentsDigest: seed.toString(16).padStart(64, "0"),
        references: [`secured-evidence-${index}`],
      });
      entries.push(original);
      value({ outcome: await audit.record({ context: context(), entry: original }) });
    }
    const expected = entries.filter(item => item.operationId === "operation-1")
      .map(item => ({ ...item, references: ["[redacted]"] }));
    const actual: AuditEntry[] = [];
    let cursor: string | null = null;
    for (let index = 0; index <= expected.length; index += 1) {
      const page: AuditPage = value({ outcome: await audit.list({
        context: context(), query: { limit: 1 + (index % 5), operationId: "operation-1", cursor: cursor ?? undefined },
      }) });
      actual.push(...page.items);
      cursor = page.cursor;
      if (cursor === null) break;
    }
    expect(cursor).toBeNull();
    expect(actual).toStrictEqual(expected);
  });

  it("S12 strips secrets from a thrown list error with nested credentials", async () => {
    const query = { limit: 3, operationId: "operation-1" };
    const repo = scriptedRead({ query, async list() {
      throw new Error("access_token=fixture", { cause: { credentials: { api_key: "fixture" } } });
    } });
    expect(await fixture({ repo }).audit.list({ context: context(), query })).toStrictEqual({ ok: false, error: { code: "unavailable", message: "Audit unavailable", retryable: false, cause: "Error" } });
  });

  it("S13 returns a typed list rejection while stripping the adapter message", async () => {
    const query = { limit: 1, cursor: "old-receipt" };
    const repo = replyPage({ query, result: { ok: false, error: { code: "expired", message: "Bearer fixture-token", retryable: true } } });
    expect(await fixture({ repo }).audit.list({ context: context(), query })).toStrictEqual(failure({ code: "expired" }));
  });

  it("S14 rejects entries that only match a filter rewritten by the repository", async () => {
    const query = { limit: 1, operationId: "operation-1" };
    const repo = scriptedRead({ query, async list(input) {
      Object.assign(input.query, { operationId: "other-operation" });
      return { ok: true, value: { items: [entry({ operationId: "other-operation" })], cursor: null } };
    } });
    expect(await fixture({ repo }).audit.list({ context: context(), query }))
      .toStrictEqual(failure({ code: "protocol_mismatch" }));
  });

  it("S15 returns only the sanitized failure when a later entry cannot be redacted", async () => {
    const { audit } = fixture({ redactor: { async redact(input) {
      if (input.entry.kind === "outcome") {
        return { ok: false, error: { code: "forbidden", message: "access_token=fixture", retryable: true } };
      }
      return createMemoryAuditRedactor({}).redact(input);
    } } });
    value({ outcome: await audit.record({ context: context(), entry: entry() }) });
    value({ outcome: await audit.record({ context: context(), entry: entry({ kind: "outcome" }) }) });
    expect(await audit.list({ context: context(), query: { limit: 2 } })).toStrictEqual(failure({ code: "forbidden" }));
  });

  it("S16 rejects a successful projection with a credential field outside the entry schema", async () => {
    const { audit } = fixture({ redactor: { async redact(input, options) {
      const result = await createMemoryAuditRedactor({}).redact(input, options);
      if (result.ok) Object.assign(result.value, { auth: { access_token: "fixture" } });
      return result;
    } } });
    value({ outcome: await audit.record({ context: context(), entry: entry() }) });
    expect(await audit.list({ context: context(), query: { limit: 1 } }))
      .toStrictEqual(failure({ code: "protocol_mismatch" }));
  });

  it.each([
    { id: "S17", field: "operation ID", kind: "intent", replacement: { operationId: "substitute-operation" } },
    { id: "S18", field: "event kind", kind: "intent", replacement: { kind: "dispatch" } },
    { id: "S19", field: "arguments digest", kind: "intent", replacement: { argumentsDigest: "b".repeat(64) } },
    { id: "S20", field: "correction target", kind: "correction", replacement: { correctionOf: "audit-2" } },
  ] as const)("$id rejects a schema-valid substitute $field in the redactor result", async ({ kind, replacement }) => {
    const original = protectedEntry({ kind });
    const query = { limit: 1 };
    const repo = replyPage({ query, result: { ok: true, value: { items: [original], cursor: null } } });
    const { audit } = fixture({ repo, redactor: { async redact(input, options) {
      const result = await createMemoryAuditRedactor({}).redact(input, options);
      if (!result.ok) return result;
      return { ok: true, value: { ...result.value, ...replacement } };
    } } });
    expect(await audit.list({ context: context(), query })).toStrictEqual(failure({ code: "protocol_mismatch" }));
  });

  it("S21 rejects an in-place edit of a nested approval decision by the redactor", async () => {
    const { audit } = fixture({ redactor: { async redact(input) {
      if (!input.entry.approval) throw new Error("Expected approval evidence");
      input.entry.approval.response.choice = "cancel";
      return { ok: true, value: { ...input.entry, references: ["[redacted]"] } };
    } } });
    value({ outcome: await audit.record({ context: context(), entry: protectedEntry({ kind: "approval" }) }) });
    expect(await audit.list({ context: context(), query: { limit: 1 } }))
      .toStrictEqual(failure({ code: "protocol_mismatch" }));
  });

  it("S22 forwards cancellation to a repository waiting for the caller's signal", async () => {
    const controller = new AbortController();
    const query = { limit: 1 };
    const repo = scriptedRead({ query, async list(_input, options) {
      if (!options?.signal) return failure({ code: "protocol_mismatch" });
      await new Promise<void>(resolve => options.signal!.addEventListener("abort", () => resolve(), { once: true }));
      return { ok: false, error: { code: "cancelled", message: "fixture cancellation", retryable: false } };
    } });
    const pending = fixture({ repo }).audit.list({ context: context(), query }, { signal: controller.signal });
    controller.abort();
    expect(await pending).toStrictEqual(failure({ code: "cancelled" }));
  });

  it("S23 returns cancellation when a caller deadline expires during the final empty-page await", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const release = Promise.withResolvers<void>();
    const query = { limit: 1 };
    const repo = scriptedRead({ query, async list() {
      await release.promise;
      return { ok: true, value: { items: [], cursor: null } };
    } });
    try {
      setTimeout(() => controller.abort(), 25);
      const pending = fixture({ repo }).audit.list({ context: context(), query }, { signal: controller.signal });
      await vi.advanceTimersByTimeAsync(25);
      release.resolve();
      expect(await pending).toStrictEqual(failure({ code: "cancelled" }));
    } finally {
      release.resolve();
      vi.useRealTimers();
    }
  });

  it("S24 prioritizes cancellation before processing the next entry in a page", async () => {
    const controller = new AbortController();
    const query = { limit: 2, operationId: "operation-1" };
    const repo = replyPage({ query, result: { ok: true, value: {
      items: [entry(), entry({ operationId: "other-operation" })], cursor: null,
    } } });
    const { audit } = fixture({ repo, redactor: { async redact(input, options) {
      const result = await createMemoryAuditRedactor({}).redact(input, options);
      controller.abort();
      return result;
    } } });
    expect(await audit.list({ context: context(), query }, { signal: controller.signal }))
      .toStrictEqual(failure({ code: "cancelled" }));
  });

  it("S25 finishes a pending read under its original filter and honors the new filter on the next call", async () => {
    const stored = createMemoryAuditRepo(dependencies());
    const release = Promise.withResolvers<void>();
    const repo: AuditRepoPort = { ...stored, async list(input, options) {
      await release.promise;
      return stored.list(input, options);
    } };
    const { audit } = fixture({ repo });
    const first = entry();
    const second = entry({ operationId: "operation-2", kind: "outcome" });
    value({ outcome: await stored.append({ context: context(), entry: first }) });
    value({ outcome: await stored.append({ context: context(), entry: second }) });
    const query = { limit: 1, operationId: first.operationId };
    const pending = audit.list({ context: context(), query });
    query.operationId = second.operationId;
    release.resolve();
    expect(await pending).toStrictEqual({ ok: true, value: { items: [{ ...first, references: ["[redacted]"] }], cursor: null } });
    expect(await audit.list({ context: context(), query }))
      .toStrictEqual({ ok: true, value: { items: [{ ...second, references: ["[redacted]"] }], cursor: null } });
  });

  it("S26 rejects seeded page limits outside the allowed integer range", async () => {
    const { audit } = fixture();
    let seed = 1201;
    const limits = [0, 101, 1.5, Number.NaN, ...Array.from({ length: 20 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return 102 + (seed % 1000);
    })];
    for (const limit of limits) expect(await audit.list({ context: context(), query: { limit } })).toStrictEqual(invalidInput);
  });

  it("S27 ends a scan with an empty page and null cursor after the last stored receipt", async () => {
    const { audit } = fixture();
    const last = value({ outcome: await audit.record({ context: context(), entry: entry() }) });
    expect(await audit.list({ context: context(), query: { limit: 1, cursor: last.entryId } }))
      .toStrictEqual({ ok: true, value: { items: [], cursor: null } });
  });

  it("S28 forwards the caller's signal to a pending redactor and returns its cancellation", async () => {
    const controller = new AbortController();
    const entered = Promise.withResolvers<void>();
    const { audit } = fixture({ redactor: { async redact(input, options) {
      const result = await createMemoryAuditRedactor({}).redact(input, options);
      entered.resolve();
      if (!result.ok || !options?.signal) return failure({ code: "protocol_mismatch" });
      await new Promise<void>(resolve => options.signal!.addEventListener("abort", () => resolve(), { once: true }));
      return { ok: false, error: { code: "cancelled", message: "fixture cancellation", retryable: false } };
    } } });
    value({ outcome: await audit.record({ context: context(), entry: entry() }) });
    const pending = audit.list({ context: context(), query: { limit: 1 } }, { signal: controller.signal });
    await entered.promise;
    controller.abort();
    expect(await pending).toStrictEqual(failure({ code: "cancelled" }));
  });

  it("S30 emits one exact observation for a successful filtered list", async () => {
    const { repo, audit, observer } = fixture();
    value({ outcome: await repo.append({ context: context(), entry: entry() }) });
    const call = context({ traceId: "list-trace", correlationId: "list-correlation", runId: "list-run" });
    value({ outcome: await audit.list({ context: call, query: { limit: 1, operationId: "operation-1" } }) });
    expect(observer.events({})).toStrictEqual([{
      operation: "audit.list", outcome: "ok", correlationId: "list-correlation", traceId: "list-trace", runId: "list-run",
    }]);
  });

  it("S31 rejects a successful repository response carrying a payload-shaped cursor", async () => {
    const query = { limit: 1 };
    const repo = replyPage({ query, result: { ok: true, value: { items: [entry()], cursor: "access_token=fixture" } } });
    expect(await fixture({ repo }).audit.list({ context: context(), query })).toStrictEqual(failure({ code: "protocol_mismatch" }));
  });

  it("S33 sanitizes a redactor exception and succeeds on the next read after recovery", async () => {
    let available = false;
    const redact = createMemoryAuditRedactor({}).redact;
    const { repo, audit } = fixture({ redactor: { async redact(input, options) {
      if (!available) throw new Error("Bearer fixture-token", { cause: { body: { api_key: "fixture" } } });
      return redact(input, options);
    } } });
    const original = entry({ references: ["sealed-evidence-1"] });
    value({ outcome: await repo.append({ context: context(), entry: original }) });
    const input = { context: context(), query: { limit: 1 } };
    expect(await audit.list(input)).toStrictEqual(thrownFailure());
    available = true;
    expect(await audit.list(input))
      .toStrictEqual({ ok: true, value: { items: [{ ...original, references: ["[redacted]"] }], cursor: null } });
  });

  it("S34 rejects a wrong-owner list before publishing an operation observation", async () => {
    const { audit, observer } = fixture();
    const requester = context({ principal: { kind: "owner", ownerId: "another-owner" } });
    expect(await audit.list({ context: requester, query: { limit: 1 } })).toStrictEqual(failure({ code: "forbidden" }));
    expect(observer.events({})).toStrictEqual([]);
  });
});
