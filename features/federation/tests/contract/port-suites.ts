import { describe, it, expect } from "vitest";
import type { McpTransportPort } from "../../index.js";
import { context, call, echoResult } from "../fixtures/domain.js";

export type TransportFixture = { port: McpTransportPort; cleanup: () => Promise<void> };

/** Cleanup is guaranteed for memory, real HTTP and child-process stdio transports alike. */
async function transportCase(required: { create: () => Promise<TransportFixture>; assert: (required: { port: McpTransportPort }) => Promise<void> }): Promise<void> {
  const fixture = await required.create();
  try { await required.assert({ port: fixture.port }); }
  finally { await fixture.cleanup(); }
}

/** The SAME transport suite runs against memory and real local HTTP/stdio fixtures. */
export function McpTransportPortSuite(required: { name: string; create: () => Promise<TransportFixture> }) {
  describe(`McpTransportPort (${required.name})`, () => {
    it("preserves exact arguments, stable operation ID and all trace IDs at the remote tool", async () => {
      await transportCase({ create: required.create, assert: async ({ port }) => {
        const request = call({});
        const result = await port.invoke({ context, call: request, credentialReference: "broker-reference", dispatchFence: { isCurrent: () => true } });
        expect(result).toEqual({ ok: true, value: echoResult({ call: request, context }) });
      } });
    });
    it("rejects a bad digest before egress", async () => {
      await transportCase({ create: required.create, assert: async ({ port }) => {
        const result = await port.invoke({ context, call: { ...call({}), argumentsDigest: "0".repeat(64) }, credentialReference: "broker-reference", dispatchFence: { isCurrent: () => true } });
        expect(result.ok).toBe(false);
      } });
    });
    it("denies cancellation before handoff", async () => {
      await transportCase({ create: required.create, assert: async ({ port }) => {
        expect((await port.invoke({ context, call: call({}), credentialReference: "broker-reference", dispatchFence: { isCurrent: () => true } }, { signal: AbortSignal.abort() })).ok).toBe(false);
      } });
    });
    it("denies a revoked dispatch fence before handoff", async () => {
      await transportCase({ create: required.create, assert: async ({ port }) => {
        const result = await port.invoke({ context, call: call({}), credentialReference: "broker-reference", dispatchFence: { isCurrent: () => false } });
        expect(result.ok).toBe(false);
      } });
    });
    it.each(["tainted", "invalid"])("rejects %s MCP results", async query => {
      await transportCase({ create: required.create, assert: async ({ port }) => {
        const result = await port.invoke({ context, call: call({ query }), credentialReference: "broker-reference", dispatchFence: { isCurrent: () => true } });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.retryable).toBe(false);
      } });
    });
    it("reports an oversized item without losing the rest of the result", async () => {
      await transportCase({ create: required.create, assert: async ({ port }) => {
        const result = await port.invoke({ context, call: call({ query: "oversized" }), credentialReference: "broker-reference", dispatchFence: { isCurrent: () => true } });
        expect(result).toEqual({ ok: true, value: { operationId: "operation", status: "succeeded", content: [
          { type: "text", text: "A result item was too large and was skipped." }, { type: "text", text: "Keep this item." },
        ] } });
      } });
    });
    it("maps uncertain non-idempotent outcomes without retrying", async () => {
      await transportCase({ create: required.create, assert: async ({ port }) => {
        const result = await port.invoke({ context, call: call({ query: "unknown" }), credentialReference: "broker-reference", dispatchFence: { isCurrent: () => true } });
        expect(result).toEqual({ ok: true, value: { operationId: "operation", status: "unknown", content: [] } });
      } });
    });
    it("disposes idempotently and reconnects on a distinct operation", async () => {
      await transportCase({ create: required.create, assert: async ({ port }) => {
        expect((await port.invoke({ context, call: call({}), credentialReference: "broker-reference", dispatchFence: { isCurrent: () => true } })).ok).toBe(true);
        expect(await port.dispose({ connectionId: "fixture" })).toEqual({ ok: true, value: undefined });
        expect(await port.dispose({ connectionId: "fixture" })).toEqual({ ok: true, value: undefined });
        const request = call({ operationId: "next-operation" });
        expect(await port.invoke({ context, call: request, credentialReference: "broker-reference", dispatchFence: { isCurrent: () => true } })).toEqual({ ok: true, value: echoResult({ context, call: request }) });
      } });
    });
  });
}
