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

/** Host port that shrinks a picture to at most maxBytes; undefined when it cannot. */
export type FitImage = (required: { mimeType: string; data: string; maxBytes: number }) => Promise<{ mimeType: string; data: string } | undefined>;

const imageBlock = mcpMediaBlocks[0];
type ImageBlock = z.infer<typeof imageBlock>;
type MappedBlock = { block: unknown; image?: ImageBlock; oversized?: boolean };

const legacyBlock = z.object({ type: z.enum(["text", "resource_link"]) });
const jsonKind = z.object({ type: z.literal("json") });
const remoteBlock = z.discriminatedUnion("type", [textResultBlock, linkBlock, ...mcpMediaBlocks]);

/** Validate the bounded envelope before Jini can normalize isError or strip metadata. */
export function parseRemoteResult(required: { input: unknown }): Outcome<z.infer<typeof remoteResultSchema>> {
  return parseJson({ schema: remoteResultSchema, input: required.input, maxBytes: remoteWireMaxBytes });
}

function normalizeImage({ image }: { image: ImageBlock }) {
  const { images } = extractFederatedImageBlocks({ content: [image], maxResultBytes: resultBudget });
  return images[0];
}

function oversizedBlock({ input, allowOversizedImage }: { input: unknown; allowOversizedImage: boolean }): MappedBlock {
  if (!allowOversizedImage) return { block: tooLarge };
  // Oversized images exceed per-block resultBudget; validate up to the wire limit so fitImage can shrink them.
  const image = parseJson({ schema: imageBlock, input, maxBytes: remoteWireMaxBytes });
  return image.ok ? { block: tooLarge, image: image.value, oversized: true } : { block: tooLarge };
}

function mapImageBlock({ image, allowOversizedImage }: { image: ImageBlock; allowOversizedImage: boolean }): MappedBlock {
  const normalized = normalizeImage({ image });
  if (normalized) return { block: normalized, image };
  return allowOversizedImage ? { block: tooLarge, image, oversized: true } : { block: tooLarge };
}

function mapBlock({ input, allowOversizedImage }: { input: unknown; allowOversizedImage: boolean }): Outcome<MappedBlock> {
  const item = parseJson({ schema: remoteBlock, input, maxBytes: resultBudget });
  if (!item.ok) {
    if (item.error.code === "limit_exceeded") return success({ value: oversizedBlock({ input, allowOversizedImage }) });
    // Keep the existing refusal for malformed text or links. Embedded files are never fetched.
    return legacyBlock.safeParse(input).success ? item : success({ value: { block: unreadable } });
  }
  if (item.value.type === "resource_link") return success({ value: { block: { type: "json", data: item.value } } });
  if (item.value.type !== "image") return success({ value: { block: item.value } });
  return success({ value: mapImageBlock({ image: item.value, allowOversizedImage }) });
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

async function fitOversizedImage({ image, maxBytes, fitImage }: { image: ImageBlock; maxBytes: number; fitImage: FitImage }): Promise<unknown> {
  if (maxBytes <= 0) return undefined;
  let fitted: { mimeType: string; data: string } | undefined;
  try {
    fitted = await fitImage({ mimeType: image.mimeType, data: image.data, maxBytes });
  } catch { /* An unreadable image cannot supply a bounded preview. */
    return undefined;
  }
  if (!fitted) return undefined;
  const parsed = parseJson({ schema: imageBlock, input: { type: "image", mimeType: fitted.mimeType, data: fitted.data }, maxBytes: resultBudget });
  if (!parsed.ok) return undefined;
  return normalizeImage({ image: parsed.value });
}

async function placeBlock({ mapped, remaining, noteBytes, fitImage }: {
  mapped: MappedBlock; remaining: number; noteBytes: number; fitImage?: FitImage;
}): Promise<{ block: unknown; spent: number }> {
  if (!mapped.oversized) {
    const extra = byteLength({ value: mapped.block }) - noteBytes;
    if (extra <= remaining) return { block: mapped.block, spent: extra };
  }
  if (!mapped.image || !fitImage) return { block: tooLarge, spent: 0 };
  const fitted = await fitOversizedImage({ image: mapped.image, maxBytes: remaining + noteBytes - 1, fitImage });
  if (!fitted) return { block: tooLarge, spent: 0 };
  const extra = byteLength({ value: fitted }) - noteBytes;
  if (extra > remaining) return { block: tooLarge, spent: 0 };
  return { block: fitted, spent: extra };
}

function insertStructured({ blocks, block }: { blocks: unknown[]; block?: unknown }): unknown[] {
  if (!block) return blocks;
  if (blocks.length === maxContent) {
    blocks.splice(maxContent - 2, 2, { type: "text", text: "Some result items were omitted to fit the content limit." });
  }
  // Output-schema validation reads the first JSON item as the structured result.
  const firstLink = blocks.findIndex(item => jsonKind.safeParse(item).success);
  blocks.splice(firstLink < 0 ? blocks.length : firstLink, 0, block);
  return blocks;
}

async function mapContent(
  { content, structuredContent }: z.infer<typeof remoteResultSchema>,
  optional?: { fitImage?: FitImage },
): Promise<Outcome<unknown[]>> {
  // Reserve a note for each position so a large block cannot crowd out later blocks or the structured result.
  const noteBytes = byteLength({ value: unreadable });
  const capacity = resultBudget - 512 - (content.length + 1) * noteBytes;
  const structured = reserveStructured({ data: structuredContent, capacity });
  let remaining = capacity - structured.bytes;
  let seenImage = false;
  const blocks: unknown[] = [];
  for (const input of content) {
    const fitImage = seenImage ? undefined : optional?.fitImage;
    const item = mapBlock({ input, allowOversizedImage: Boolean(fitImage) });
    if (!item.ok) return item;
    if (item.value.image) seenImage = true;
    const placed = await placeBlock({ mapped: item.value, remaining, noteBytes, fitImage });
    remaining -= placed.spent;
    blocks.push(placed.block);
  }
  return success({ value: insertStructured({ blocks, block: structured.block }) });
}

/** Keep the content order and the structured result's position before the first JSON link. */
export async function mapRemoteResult(
  { raw, operationId }: { raw: RemoteToolResult; operationId: string },
  optional?: { fitImage?: FitImage },
): Promise<Outcome<ExternalToolResult>> {
  const parsed = parseRemoteResult({ input: { content: raw.content,
    ...(raw.structuredContent === undefined ? {} : { structuredContent: raw.structuredContent }),
    ...(raw.isError === undefined ? {} : { isError: raw.isError }) } });
  if (!parsed.ok) return parsed;
  const content = await mapContent(parsed.value, optional);
  if (!content.ok) return content;
  return validateResult({ input: { operationId, status: parsed.value.isError ? "failed" : "succeeded", content: content.value },
    operationId, maxBytes: 64512, maxContent });
}
