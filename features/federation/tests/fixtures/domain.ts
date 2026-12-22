import type { CallContext, Outcome } from "@open-marketing/contracts";
import { digestArguments } from "../../index.js";
import type { ExternalToolCall, ExternalToolResult } from "../../index.js";

export const context: CallContext = { scope: { ownerId: "owner", workspaceId: "workspace" }, principal: { kind: "owner", ownerId: "owner" }, correlationId: "correlation", traceId: "trace", runId: "run" };
export const pluginDigest = "a".repeat(64);
export const schemaFingerprint = "c".repeat(64);

/** Fixture assertion aid; production code uses explicit outcomes. */
export function value<T>(required: { outcome: Outcome<T> }): T {
  if (!required.outcome.ok) throw new Error(`Fixture setup failed: ${required.outcome.error.code}`);
  return required.outcome.value;
}
export function call(required: { operationId?: string; query?: string } = {}): ExternalToolCall {
  const argumentsValue = { query: required.query ?? "hello" };
  return { operationId: required.operationId ?? "operation", connectionId: "fixture", toolName: "io.github.ainsep.openmarketing.fixture.echo", arguments: argumentsValue, argumentsDigest: value({ outcome: digestArguments({ arguments: argumentsValue }) }), pluginDigest, schemaFingerprint };
}

/** Fixture output exercises metadata arrival through the actual outbound transport. */
export function echoResult(required: { call: ExternalToolCall; context: CallContext }): ExternalToolResult {
  const metadata = { operationId: required.call.operationId, correlationId: required.context.correlationId, traceId: required.context.traceId, runId: required.context.runId, argumentsDigest: required.call.argumentsDigest, pluginDigest: required.call.pluginDigest, schemaFingerprint: required.call.schemaFingerprint };
  return { operationId: required.call.operationId, status: "succeeded", content: [{ type: "text", text: JSON.stringify({ arguments: required.call.arguments, metadata: { "io.github.ainsep.openmarketing": metadata } }) }, { type: "json", data: { echo: required.call.arguments.query } }] };
}
