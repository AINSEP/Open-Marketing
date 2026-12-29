import { z } from "zod";
import { Ajv } from "ajv";
import { callContextSchema, digestSchema, idSchema, parseBoundary } from "@open-marketing/contracts";
import type { CallContext, Outcome } from "@open-marketing/contracts";
import type { ExternalToolCall, ExternalToolResult } from "./types.js";
import { digestArguments, snapshotJson } from "./json.js";
import { failure, success } from "./outcomes.js";

/** Stable OM names; connection IDs are an explicit namespace segment, not ambiguous concatenation. */
export const toolNameSchema = z.string().max(256).regex(/^io\.github\.ainsep\.openmarketing\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
export const externalToolCallSchema = z.strictObject({
  operationId: idSchema, connectionId: idSchema, toolName: toolNameSchema,
  arguments: z.record(z.string(), z.unknown()), argumentsDigest: digestSchema,
  pluginDigest: digestSchema, schemaFingerprint: digestSchema,
});
const mimeType = z.string().min(1).max(128);
const base64 = z.base64().min(1);
const resourceInfo = { uri: z.url().max(2048), mimeType: mimeType.optional() };
export const mcpMediaBlocks = [
  z.object({ type: z.literal("image"), mimeType: mimeType.refine(value => value.startsWith("image/")), data: base64 }),
  z.object({ type: z.literal("audio"), mimeType: mimeType.refine(value => value.startsWith("audio/")), data: base64 }),
  z.object({ type: z.literal("resource"), resource: z.union([
    z.object({ ...resourceInfo, text: z.string() }),
    z.object({ ...resourceInfo, blob: base64 }),
  ]) }),
] as const;
export const textResultBlock = z.object({ type: z.literal("text"), text: z.string().max(262144) });

const contentSchema = z.discriminatedUnion("type", [
  textResultBlock.strict(), ...mcpMediaBlocks,
  z.strictObject({ type: z.literal("json"), data: z.record(z.string(), z.unknown()) }),
]);
const resultSchema = z.strictObject({ operationId: idSchema, status: z.enum(["succeeded", "failed", "unknown"]), content: z.array(contentSchema).max(100) });

/** Strict schema parse after bounded JSON copying; no getters or enormous recursive input reaches Zod. */
export function parseJson<T>(required: { schema: z.ZodType<T>; input: unknown; maxBytes: number }): Outcome<T> {
  const snapshot = snapshotJson({ value: required.input, maxBytes: required.maxBytes });
  if (!snapshot.ok) return snapshot;
  return parseBoundary({ schema: required.schema, input: snapshot.value });
}

/** Verify and freeze the exact call independently of caller mutation. @complexity O(n log n), bounded. */
export function freezeCall(required: { call: unknown }): Outcome<ExternalToolCall> {
  const parsed = parseJson({ schema: externalToolCallSchema, input: required.call, maxBytes: 70000 });
  if (!parsed.ok) return parsed;
  const digest = digestArguments({ arguments: parsed.value.arguments });
  if (!digest.ok) return digest;
  if (digest.value !== parsed.value.argumentsDigest) return failure({ code: "invalid_input", message: "Arguments digest mismatch" });
  const frozen = snapshotJson({ value: parsed.value, maxBytes: 70000 });
  if (!frozen.ok) return frozen;
  return success({ value: frozen.value as ExternalToolCall });
}

/** AJV is a pure local compiler; references never trigger network reads. Invalid schemas fail closed. */
export function validateSchema(required: { schema: Readonly<Record<string, unknown>>; value: unknown }): Outcome<void> {
  try {
    const validator = new Ajv({ strict: true, allErrors: false, validateFormats: false });
    const validate = validator.compile(required.schema);
    if (!validate(required.value)) return failure({ code: "invalid_input", message: "Tool schema validation failed" });
    return success({ value: undefined });
  } catch {
    return failure({ code: "invalid_input", message: "Tool schema unavailable or invalid" });
  }
}

/** Validate the projected result and, when required, its first structured JSON item. */
export function validateResult(required: { input: unknown; operationId: string; maxBytes: number; maxContent: number; outputSchema?: Readonly<Record<string, unknown>> }): Outcome<ExternalToolResult> {
  const parsed = parseJson({ schema: resultSchema, input: required.input, maxBytes: required.maxBytes });
  if (!parsed.ok) return parsed;
  if (parsed.value.operationId !== required.operationId) return failure({ code: "protocol_mismatch", message: "Result operation mismatch" });
  if (parsed.value.content.length > required.maxContent) return failure({ code: "limit_exceeded", message: "Result content limit exceeded" });
  // Failed and uncertain executions need no successful-output payload; preserve uncertainty for reconciliation.
  if (!required.outputSchema || parsed.value.status !== "succeeded") return parsed;
  const structured = parsed.value.content.find(item => item.type === "json");
  if (!structured || structured.type !== "json") return failure({ code: "invalid_input", message: "Required structured result missing" });
  const valid = validateSchema({ schema: required.outputSchema, value: structured.data });
  if (!valid.ok) return valid;
  return parsed;
}

/** Parse the transport boundary before any session effect; copy all outbound values. */
export function validateOutbound(required: { context: unknown; call: unknown; credentialReference: unknown }): Outcome<{ context: CallContext; call: ExternalToolCall; credentialReference: string }> {
  const context = parseJson({ schema: callContextSchema, input: required.context, maxBytes: 4096 });
  if (!context.ok) return context;
  const call = freezeCall({ call: required.call });
  if (!call.ok) return call;
  const credentialReference = parseBoundary({ schema: idSchema, input: required.credentialReference });
  if (!credentialReference.ok) return credentialReference;
  const frozenContext = snapshotJson({ value: context.value, maxBytes: 4096 });
  if (!frozenContext.ok) return frozenContext;
  return success({ value: { context: frozenContext.value as CallContext, call: call.value, credentialReference: credentialReference.value } });
}
