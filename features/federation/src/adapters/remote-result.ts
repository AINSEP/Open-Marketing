import { z } from "zod";
import type { Outcome } from "@open-marketing/contracts";
import type { RemoteToolResult } from "@jini-ai/mcp/federation";
import type { ExternalToolResult } from "../types.js";
import { parseJson, validateResult } from "../validation.js";

const contentItemSchema = z.union([
  z.object({ type: z.literal("text"), text: z.string().max(262144) }),
  // Image, audio, resource and resource_link items (Higgsfield sends these once a job finishes).
  z.object({ type: z.string().min(1).max(64), uri: z.string().max(4096).optional(), name: z.string().max(1024).optional(), mimeType: z.string().max(256).optional() }).passthrough(),
]);
const remoteResultSchema = z.object({
  content: z.array(contentItemSchema).max(100),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  isError: z.boolean().optional(),
});

/** Validate before Jini's permissive projection; discard MCP metadata only after bounding it.
 * @returns Typed failure for unsupported content or invalid fields. @complexity O(n), n<=262144 bytes.
 */
export function parseRemoteResult(required: { input: unknown }): Outcome<z.infer<typeof remoteResultSchema>> {
  // Inline image or audio data can be large; it is bounded here and never passed on (see contentText).
  return parseJson({ schema: remoteResultSchema, input: required.input, maxBytes: 4 * 1024 * 1024 });
}

/** Map a validated Jini result into the agent-safe OM envelope; no provider config or metadata.
 * Jini explicitly returns undefined optional fields, so omit those before strict JSON copying.
 * @returns Bounded text/JSON or typed failure. @complexity O(n) bounded result copying.
 */
export function mapRemoteResult(required: { raw: RemoteToolResult; operationId: string }): Outcome<ExternalToolResult> {
  const input = { content: required.raw.content,
    ...(required.raw.structuredContent === undefined ? {} : { structuredContent: required.raw.structuredContent }),
    ...(required.raw.isError === undefined ? {} : { isError: required.raw.isError }) };
  const parsed = parseRemoteResult({ input });
  if (!parsed.ok) return parsed;
  const content: unknown[] = parsed.value.content.map(item => ({ type: "text", text: contentText({ item }) }));
  if (parsed.value.structuredContent !== undefined) content.push({ type: "json", data: parsed.value.structuredContent });
  return validateResult({ input: { operationId: required.operationId, status: parsed.value.isError ? "failed" : "succeeded", content }, operationId: required.operationId, maxBytes: 262144, maxContent: 100 });
}

/** Text passes through; other MCP items become a short note naming their type and any link,
 * so the agent sees what arrived without raw image or audio bytes. */
function contentText(required: { item: z.infer<typeof contentItemSchema> }): string {
  const item = required.item as { type: string; text?: unknown; uri?: string; name?: string; mimeType?: string; resource?: { uri?: unknown; text?: unknown } };
  if (item.type === "text" && typeof item.text === "string") return item.text;
  const uri = item.uri ?? (typeof item.resource?.uri === "string" ? item.resource.uri : undefined);
  const text = typeof item.resource?.text === "string" ? item.resource.text.slice(0, 65536) : undefined;
  return [`[${item.type}${item.mimeType ? ' ' + item.mimeType : ''}${item.name ? ' ' + item.name : ''}]`, uri, text].filter(Boolean).join(' ');
}
