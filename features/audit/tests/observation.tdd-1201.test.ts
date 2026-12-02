import { describe, expect, it } from "vitest";
import { createAuditService, createMemoryAuditObserver, createMemoryAuditRedactor, createMemoryAuditRepo } from "../index.js";
import { observe } from "../src/observation.js";
import { context, dependencies, entry } from "./fixtures.js";

const successEvent = {
  operation: "audit.record", outcome: "ok",
  correlationId: "correlation-1", traceId: "trace-1", runId: "run-1",
};

describe("audit observation", () => {
  it("O01 emits only the exact envelope for a successful outcome holding evidence", () => {
    const observer = createMemoryAuditObserver({});
    observe({
      observer, context: context(), operation: "audit.record",
      outcome: { ok: true, value: entry({ references: ["Bearer fixture-token"] }) },
    });
    expect(observer.events({})).toStrictEqual([successEvent]);
  });

  it("O02 emits the failure code and an undefined run ID when the call omits it", () => {
    const observer = createMemoryAuditObserver({});
    observe({
      observer, context: context({ runId: undefined }), operation: "audit.list",
      outcome: { ok: false, error: { code: "conflict", message: "access_token=fixture", retryable: true } },
    });
    expect(observer.events({})).toStrictEqual([{
      operation: "audit.list", outcome: "conflict", correlationId: "correlation-1", traceId: "trace-1", runId: undefined,
    }]);
  });

  it.each([
    { id: "O03", field: "correlationId", payload: "Bearer fixture-token" },
    { id: "O04", field: "traceId", payload: "access_token=fixture" },
    { id: "O05", field: "runId", payload: '{"api_key":"fixture"}' },
  ])("$id withholds payload-shaped $field while retaining safe sibling IDs", ({ field, payload }) => {
    const observer = createMemoryAuditObserver({});
    observe({
      observer, context: context({ [field]: payload }),
      operation: "audit.record", outcome: { ok: true, value: undefined },
    });
    expect(observer.events({})).toStrictEqual([{ ...successEvent, [field]: "[redacted]" }]);
  });

  it("O06 preserves the first receipt when the observer throws and emits the next safe event", async () => {
    const capture = createMemoryAuditObserver({});
    const repo = createMemoryAuditRepo(dependencies());
    const observer: typeof capture.observe = event => {
      if (event.correlationId === "correlation-1") {
        throw new Error("Bearer fixture-token", { cause: { headers: { api_key: "fixture" } } });
      }
      capture.observe(event);
    };
    const audit = createAuditService({ repo, redactor: createMemoryAuditRedactor({}) }, { observer: { observe: observer } });
    expect(await audit.record({ context: context(), entry: entry() }))
      .toStrictEqual({ ok: true, value: { entryId: "audit-1", recordedAt: 1234 } });
    await audit.record({ context: context({ correlationId: "correlation-2" }), entry: entry({ kind: "outcome" }) });
    expect(capture.events({})).toStrictEqual([{ ...successEvent, correlationId: "correlation-2" }]);
  });

});
