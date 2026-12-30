import { z } from 'zod';
import type { Outcome } from '@open-marketing/contracts';
import { compactToolPicture } from './tool-picture.js';

const imageBlockSchema = z.object({
  type: z.literal('image'),
  mimeType: z.string().min(1).refine(value => value.startsWith('image/')),
  data: z.string().min(1),
});

const textBlockSchema = z.object({
  type: z.literal('text'),
  text: z.string(),
});

const jsonBlockSchema = z.object({
  type: z.literal('json'),
  data: z.record(z.string(), z.unknown()),
});

const audioBlockSchema = z.object({
  type: z.literal('audio'),
  mimeType: z.string().min(1),
  data: z.string().min(1),
});

const resourceBlockSchema = z.object({
  type: z.literal('resource'),
  resource: z.union([
    z.object({ uri: z.string(), mimeType: z.string().optional(), text: z.string() }),
    z.object({ uri: z.string(), mimeType: z.string().optional(), blob: z.string() }),
  ]),
});

const contentBlockSchema = z.discriminatedUnion('type', [
  imageBlockSchema,
  textBlockSchema,
  jsonBlockSchema,
  audioBlockSchema,
  resourceBlockSchema,
]);

const externalResultSchema = z.strictObject({
  operationId: z.string().min(1),
  status: z.enum(['succeeded', 'failed', 'unknown']),
  content: z.array(contentBlockSchema),
});

type ContentBlock = z.infer<typeof contentBlockSchema>;

/** Shrink one oversized MCP picture to fit inside the federation result budget. */
export async function fitFederatedImage(required: { mimeType: string; data: string; maxBytes: number }): Promise<{ mimeType: string; data: string } | undefined> {
  const compacted = await compactToolPicture(
    { content: [{ type: 'image', mimeType: required.mimeType, data: required.data }] },
    { maxBytes: required.maxBytes },
  );
  return compacted.ok ? compacted.value.image : undefined;
}

/** Project an external MCP result with a picture into the strict tool picture shape. */
export async function convertPictureOutcome({ outcome }: { outcome: Outcome<unknown> }): Promise<Outcome<unknown>> {
  if (!outcome.ok) return outcome;
  const value = await projectPictureResult({ value: outcome.value });
  return value === outcome.value ? outcome : { ok: true, value };
}

async function projectPictureResult({ value }: { value: unknown }): Promise<unknown> {
  const parsed = externalResultSchema.safeParse(value);
  if (!parsed.success) return value;
  const firstImageIndex = parsed.data.content.findIndex(block => block.type === 'image');
  if (firstImageIndex < 0) return value;
  const first = parsed.data.content[firstImageIndex];
  if (!first || first.type !== 'image') return value;
  const notes = parsed.data.content.flatMap((block, index) => index === firstImageIndex ? [] : [{ type: 'text' as const, text: blockNote({ block }) }]);
  const statusNote = parsed.data.status === 'failed' ? [{ type: 'text' as const, text: 'Tool call status: failed.' }] : [];
  const compacted = await compactToolPicture({
    content: [{ type: 'image', mimeType: first.mimeType, data: first.data }, ...statusNote, ...notes],
  });
  return compacted.ok ? compacted.value : value;
}

function blockNote({ block }: { block: ContentBlock }): string {
  switch (block.type) {
    case 'text': return block.text;
    case 'json': return JSON.stringify(block.data);
    case 'image': return 'Another picture was returned and is not shown.';
    case 'audio': return 'An audio clip was returned and is not shown.';
    case 'resource': return 'text' in block.resource ? block.resource.text : 'A binary file was returned and is not shown.';
  }
}
