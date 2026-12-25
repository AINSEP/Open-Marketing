import { z } from "zod";
import { extractFederatedImageBlocks, type RemoteToolResult } from "@jini-ai/mcp/federation";
import type { Outcome } from "@open-marketing/contracts";
import type { ExternalToolResult } from "../types.js";
import { mcpMediaBlocks, parseJson, textResultBlock, validateResult } from "../validation.js";
import { success } from "../outcomes.js";

// Match the bounded connector HTTP response and Jini stdio line size.
export const remoteWireMaxBytes = 4 * 1024 * 1024;
// Match the downstream 64 KiB tool output limit with room for keys, notes and the operation envelope.
const resultBudget = 60000;
const maxContent = 100;
const tooLarge = { type: "text", text: "A result item was too large and was skipped." } as const;
const unreadable = { type: "text", text: "A result item could not be read and was skipped." } as const;

const remoteResultSchema = z.object({
  content: z.array(z.unknown()).max(maxContent),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  isError: z.boolean().optional(),
});

const linkBlock = z.object({
  type: z.literal("resource_link"),
  name: z.string().trim().min(1).max(256),
  uri: z.url({ protocol: /^https$/ }).max(2048).refine(value => {
    const url = URL.parse(value);
    return !!url && !url.username && !url.password;
  }),
});
const legacyBlock = z.object({ type: z.enum(["text", "resource_link"]) });
const jsonKind = z.object({ type: z.literal("json") });
const remoteBlock = z.discriminatedUnion("type", [textResultBlock, linkBlock, ...mcpMediaBlocks]);

/** Validate the bounded envelope before Jini can normalize isError or strip metadata. */
export function parseRemoteResult(required: { input: unknown }): Outcome<z.infer<typeof remoteResultSchema>> {
  return parseJson({ schema: remoteResultSchema, input: required.input, maxBytes: remoteWireMaxBytes });
}

function mapBlock({ input }: { input: unknown }): Outcome<unknown> {
  const item = parseJson({ schema: remoteBlock, input, maxBytes: resultBudget });
  if (!item.ok) {
    if (item.error.code === "limit_exceeded") return success({ value: tooLarge });
    // Keep the existing refusal for malformed text or links. Embedded files are never fetched.
    return legacyBlock.safeParse(input).success ? item : success({ value: unreadable });
  }
  if (item.value.type === "resource_link") return success({ value: { type: "json", data: item.value } });
  if (item.value.type !== "image") return item;
  const { images } = extractFederatedImageBlocks({ content: [item.value], maxResultBytes: resultBudget });
  return success({ value: images[0] ?? tooLarge });
}

function byteLength({ value }: { value: unknown }): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8") + 1;
}

function reserveStructured({ data, capacity }: { data?: Record<string, unknown>; capacity: number }) {
  if (data === undefined) return { bytes: 0 };
  const block = { type: "json", data };
  const bytes = byteLength({ value: block });
  return bytes > capacity ? { block: tooLarge, bytes: 0 } : { block, bytes };
}

function mapContent({ content, structuredContent }: z.infer<typeof remoteResultSchema>): Outcome<unknown[]> {
  // Reserve a note for each position so a large block cannot crowd out later blocks or the structured result.
  const noteBytes = byteLength({ value: unreadable });
  const capacity = resultBudget - 512 - (content.length + 1) * noteBytes;
  const structured = reserveStructured({ data: structuredContent, capacity });
  let remaining = capacity - structured.bytes;
  const blocks: unknown[] = [];
  for (const input of content) {
    const item = mapBlock({ input });
    if (!item.ok) return item;
    const extra = byteLength({ value: item.value }) - noteBytes;
    if (extra > remaining) {
      blocks.push(tooLarge);
      continue;
    }
    remaining -= extra;
    blocks.push(item.value);
  }
  if (!structured.block) return success({ value: blocks });
  // Output-schema validation reads the first JSON item as the structured result.
  const firstLink = blocks.findIndex(block => jsonKind.safeParse(block).success);
  blocks.splice(firstLink < 0 ? blocks.length : firstLink, 0, structured.block);
  return success({ value: blocks });
}

/** Keep the content order and the structured result's position before the first JSON link. */
export function mapRemoteResult({ raw, operationId }: { raw: RemoteToolResult; operationId: string }): Outcome<ExternalToolResult> {
  const parsed = parseRemoteResult({ input: { content: raw.content,
    ...(raw.structuredContent === undefined ? {} : { structuredContent: raw.structuredContent }),
    ...(raw.isError === undefined ? {} : { isError: raw.isError }) } });
  if (!parsed.ok) return parsed;
  const content = mapContent(parsed.value);
  if (!content.ok) return content;
  return validateResult({ input: { operationId, status: parsed.value.isError ? "failed" : "succeeded", content: content.value },
    operationId, maxBytes: 64512, maxContent });
}
