import { describe, expect, it, vi } from "vitest";
import { createMemoryCredentialLock } from "../index.js";
import type { CredentialLockPort, Outcome } from "../index.js";
import { withCredentialLock } from "../src/locks.js";
import { reference, value } from "./fixtures.js";

const invalid = { ok: false, error: { code: "invalid_input", message: "Credential operation denied", retryable: false } } as const;
const capacity = { ok: false, error: { code: "limit_exceeded", message: "Credential operation denied", retryable: false } } as const;
const cancelled = { ok: false, error: { code: "cancelled", message: "Credential operation denied", retryable: false } } as const;
const conflict = { ok: false, error: { code: "conflict", message: "Credential version changed; resolve current connection", retryable: false } } as const;
const unavailable = { ok: false, error: { code: "unavailable", message: "Credential operation denied", retryable: true } } as const;
const success = { ok: true, value: "protected-value" } as const;
const finished = { ok: true, value: undefined } as const;

describe("memory credential lock port", () => {
  it("refuses lock references with a zero version", async () => {
    const locks = createMemoryCredentialLock({});
    expect(await locks.acquire({ reference: { ...reference, version: 0 } })).toEqual(invalid);
  });

  it("reopens a connection slot only after its held connection releases", async () => {
    const locks = createMemoryCredentialLock({ maxConnections: 1 });
    const current = value({ outcome: await locks.acquire({ reference }) });
    const other = { ...reference, connectionId: "another" };
    expect(await locks.acquire({ reference: other })).toEqual(capacity);
    expect(await locks.release(current)).toEqual(finished);
    const recentlyGranted = value({ outcome: await locks.acquire({ reference: other }) });
    expect(await locks.release(recentlyGranted)).toEqual(finished);
  });

  it("refuses a second queued waiter when the waiting limit is one", async () => {
    const locks = createMemoryCredentialLock({ maxWaiters: 1 });
    const current = value({ outcome: await locks.acquire({ reference }) });
    const waiting = locks.acquire({ reference });
    const extra = new AbortController();
    const refused = locks.acquire({ reference }, { signal: extra.signal });
    extra.abort();
    expect(await refused).toEqual(capacity);
    expect(await locks.release(current)).toEqual(finished);
    expect(await locks.release(value({ outcome: await waiting }))).toEqual(finished);
  }, 1000);

  it("grants successive versions in the order their work was queued", async () => {
    const locks = createMemoryCredentialLock({});
    const current = value({ outcome: await locks.acquire({ reference }) });
    const diary: string[] = [];
    const second = withCredentialLock({ locks, reference: { ...reference, version: 2 }, async run() {
      diary.push("second");
      return success;
    } });
    const third = withCredentialLock({ locks, reference: { ...reference, version: 3 }, async run() {
      diary.push("third");
      return success;
    } });
    expect(diary).toEqual([]);
    expect(await locks.release(current)).toEqual(finished);
    expect(await Promise.all([second, third])).toEqual([success, success]);
    expect(diary).toEqual(["second", "third"]);
  }, 1000);

  it("lets an equal connection ID in another workspace acquire independently", async () => {
    const locks = createMemoryCredentialLock({});
    const current = value({ outcome: await locks.acquire({ reference }) });
    const other = { ...reference, scope: { ...reference.scope, workspaceId: "another" } };
    const controller = new AbortController();
    const independent = locks.acquire({ reference: other }, { signal: controller.signal });
    controller.abort();
    expect(await locks.release(value({ outcome: await independent }))).toEqual(finished);
    expect(await locks.release(current)).toEqual(finished);
  }, 1000);

  it("rejects a released lease ID even after granting its successor", async () => {
    const locks = createMemoryCredentialLock({});
    const first = value({ outcome: await locks.acquire({ reference }) });
    const second = locks.acquire({ reference });
    expect(await locks.release(first)).toEqual(finished);
    const current = value({ outcome: await second });
    expect(await locks.release(first)).toEqual(conflict);
    expect(await locks.release(current)).toEqual(finished);
  });

  it("skips a queued waiter when its caller deadline aborts", async () => {
    vi.useFakeTimers();
    try {
      const locks = createMemoryCredentialLock({});
      const current = value({ outcome: await locks.acquire({ reference }) });
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 25);
      const waiting = locks.acquire({ reference }, { signal: controller.signal });
      const nextDeadline = new AbortController();
      const next = locks.acquire({ reference }, { signal: nextDeadline.signal });
      await vi.advanceTimersByTimeAsync(25);
      expect(await waiting).toEqual(cancelled);
      expect(await locks.release(current)).toEqual(finished);
      nextDeadline.abort();
      expect(await locks.release(value({ outcome: await next }))).toEqual(finished);
    } finally {
      vi.useRealTimers();
    }
  }, 1000);

  it("cannot acquire a free connection with a pre-aborted signal", async () => {
    const locks = createMemoryCredentialLock({});
    expect(await locks.acquire({ reference }, { signal: AbortSignal.abort() })).toEqual(cancelled);
  });
});

describe("credential lock wrapper", () => {
  it("releases the connection after a protected typed failure so retry can complete", async () => {
    const locks = createMemoryCredentialLock({ maxWaiters: 0 });
    const failure: Outcome<string> = { ok: false, error: { code: "conflict", message: "private dependency state", retryable: true } } as const;
    expect(await withCredentialLock({ locks, reference, async run() { return failure; } })).toEqual(conflict);
    expect(await withCredentialLock({ locks, reference, async run() { return success; } })).toEqual(success);
  }, 1000);

  it("redacts a thrown error and releases the connection for the queued caller", async () => {
    const locks = createMemoryCredentialLock({});
    const first = withCredentialLock({ locks, reference, async run() { throw new Error("secret thrown by dependency"); } });
    const next = withCredentialLock({ locks, reference, async run() { return success; } });
    expect(await first).toEqual(unavailable);
    expect(await next).toEqual(success);
  }, 1000);

  it("returns an acquisition failure without performing protected work", async () => {
    const locks = createMemoryCredentialLock({ maxConnections: 0 });
    const values: string[] = [];
    const result = await withCredentialLock({ locks, reference, async run() {
      values.push("changed");
      return success;
    } });
    expect(result).toEqual(capacity);
    expect(values).toEqual([]);
  });

  it("returns a failed release instead of the protected result", async () => {
    const memory = createMemoryCredentialLock({});
    const locks: CredentialLockPort = { ...memory, async release(input) {
      await memory.release(input);
      return conflict;
    } };
    expect(await withCredentialLock({ locks, reference, async run() { return success; } })).toEqual(conflict);
  });

  it("lets in-flight work settle before handing off an aborted caller's lease", async () => {
    const locks = createMemoryCredentialLock({});
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const work = Promise.withResolvers<void>();
    const writes: string[] = [];
    const first = withCredentialLock({ locks, reference, async run() {
      started.resolve();
      await work.promise;
      writes.push("original commit");
      return success;
    } }, { signal: controller.signal });
    await started.promise;
    controller.abort();
    const next = withCredentialLock({ locks, reference, async run() {
      return { ok: true, value: [...writes] };
    } });
    work.resolve();
    expect(await first).toEqual(success);
    expect(await next).toEqual({ ok: true, value: ["original commit"] });
  }, 1000);
});
