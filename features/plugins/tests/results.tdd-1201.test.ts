import { expect, it } from "vitest";
import { addonBoundary, addonFailure, createMemoryPluginObserver } from "../index.js";
import { attempt, installRefusal } from "../src/results.js";
import { context as seed } from "./fixtures/plugin.js";

const context = { ...seed, runId: "catalog-run" };
const operation = "addons.describe";
const unavailable = { ok: false, error: { code: "unavailable", message: "Add-on operation unavailable or denied", retryable: true } } as const;

it("replaces malformed plugin diagnostics with a redacted outcome and scoped observation", async () => {
  const observer = createMemoryPluginObserver({});
  const tainted = { ok: false, error: { code: "conflict", message: "unsafe upstream detail", retryable: false, token: "private" } } as const;
  expect(await addonBoundary({ context, operation, dependencies: { observer }, run: async () => tainted })).toEqual(unavailable);
  expect(observer.events({})).toEqual([{
    operation, outcome: "unavailable", correlationId: context.correlationId, traceId: context.traceId, runId: context.runId,
  }]);
});

it("returns cancellation before running an aborted plugin operation", async () => {
  const observer = createMemoryPluginObserver({});
  const revisions = new Map<string, string>();
  const request = { context, operation, dependencies: { observer }, run: async () => {
    revisions.set("catalog", "revision-2");
    return { ok: true as const, value: "revision-2" };
  } };
  expect(await addonBoundary(request, { signal: AbortSignal.abort() })).toEqual({
    ok: false, error: { code: "cancelled", message: "Add-on operation unavailable or denied", retryable: false },
  });
  expect(revisions.get("catalog")).toBeUndefined();
  expect(await addonBoundary(request)).toEqual({ ok: true, value: "revision-2" });
  expect(revisions.get("catalog")).toBe("revision-2");
});

it("retains the authored refusal while ignoring a structurally identical untrusted error", () => {
  const authored = addonFailure({ code: "conflict", message: "A version bump is required" });
  expect(installRefusal({ error: authored.error })).toEqual({
    ok: false, error: { code: "conflict", message: "A version bump is required", retryable: false },
  });
  expect(installRefusal({ error: { ...authored.error } })).toBeUndefined();
});

it("redacts an unexpected mutation exception with a nonretryable reconciliation outcome", async () => {
  const state = new Map([["catalog", "revision-1"]]);
  const outcome = await attempt({ async run() {
    state.set("catalog", "revision-2");
    throw new Error("private failure after publication");
  } });
  expect(outcome).toEqual({
    ok: false, error: { code: "unavailable", message: "Plugin boundary failed; reconcile before retry", retryable: false, cause: "Error" },
  });
  expect(state.get("catalog")).toBe("revision-2");
});

it("keeps a committed plugin operation successful when observation throws", async () => {
  const state = new Map([["catalog", "revision-1"]]);
  const observer = { observe() { throw new Error("Observer unavailable"); } };
  const outcome = await addonBoundary({ context, operation: "addons.install", dependencies: { observer }, async run() {
    state.set("catalog", "revision-2");
    return { ok: true, value: "revision-2" };
  } });
  expect(outcome).toEqual({ ok: true, value: "revision-2" });
  expect(state.get("catalog")).toBe("revision-2");
});

it("observes the class of a thrown failure, never its text, so a repeated 503 can be explained", async () => {
  const observer = createMemoryPluginObserver({});
  const run = async (): Promise<never> => { throw new TypeError("private database path"); };
  expect(await addonBoundary({ context, operation, dependencies: { observer }, run })).toEqual(unavailable);
  expect(observer.events({})).toEqual([{
    operation, outcome: "unavailable", correlationId: context.correlationId, traceId: context.traceId, runId: context.runId,
    vendorMessage: "TypeError",
  }]);
});
