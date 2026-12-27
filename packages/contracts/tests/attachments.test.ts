import { expect, it } from 'vitest';
import { assistantContextSchema, assistantRunRequestSchema, chatAttachmentSchema, chatDocumentMaxBytes, chatImageMaxBytes } from '../src/index.js';

const ref = { path: 'media-id', name: 'image.png', kind: 'image', size: 1048576 };
const document = { path: 'document-id', name: 'notes.pdf', kind: 'file', size: chatDocumentMaxBytes };
const settings = { mode: 'model', model: 'fixture-model', connectionId: 'connection' };

it('keeps text-only requests compatible and bounds attachment counts and sizes', () => {
 expect(assistantRunRequestSchema.parse({ prompt: 'Hello' })).toEqual({ prompt: 'Hello' });
 const attachments = [...Array(100).fill({ ...ref, size: 1 }), ...Array(100).fill(document)];
 expect(assistantRunRequestSchema.safeParse({ prompt: 'Look', attachments }).success).toBe(true);
 expect(assistantRunRequestSchema.safeParse({ prompt: 'Look', attachments: [...attachments, document] }).success).toBe(false);
 for (const size of [0, -1, 1.5, chatImageMaxBytes + 1]) expect(chatAttachmentSchema.safeParse({ ...ref, size }).success).toBe(false);
});
it('accepts document references and rejects unsafe names and unsupported kinds', () => {
 for (const name of ['', 'x'.repeat(256), 'a/b', 'a\\b', 'a\0b', 'a\nb', 'a\x7fb']) {
  expect(chatAttachmentSchema.safeParse({ ...ref, name }).success).toBe(false);
 }
 expect(chatAttachmentSchema.safeParse({ ...ref, name: '商品.png' }).success).toBe(true);
 expect(chatAttachmentSchema.safeParse(document).success).toBe(true);
 expect(chatAttachmentSchema.safeParse({ ...document, size: chatDocumentMaxBytes + 1 }).success).toBe(false);
 expect(chatAttachmentSchema.safeParse({ ...ref, kind: 'video' }).success).toBe(false);
});
it('allows bounded current-turn image data while preserving the text context limit', () => {
 const image = { mimeType: 'image/png', data: 'AAAA'.repeat(349526) };
 expect(assistantContextSchema.safeParse({ settings, messages: [], attachments: [ref], images: Array(5).fill(image) }).success).toBe(true);
 for (const images of [[{ ...image, data: 'AAAA'.repeat(Math.ceil(chatImageMaxBytes / 3) + 1) }], Array(101).fill({ ...image, data: 'AAAA' }), [{ ...image, data: '!!!!' }], [{ ...image, mimeType: 'image/gif' }]]) {
  expect(assistantContextSchema.safeParse({ settings, messages: [], images }).success).toBe(false);
 }
 expect(assistantContextSchema.safeParse({ settings, messages: Array(65).fill({ id: 'm', role: 'user', text: 'x'.repeat(65536) }) }).success).toBe(false);
});
