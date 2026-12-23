import { describe, expect, it } from 'vitest';
import { assistantContextMaxBytes, assistantContextSchema, type AssistantContext } from '@open-marketing/contracts';
import { fitContext } from '../src/context-history.js';

type Message = AssistantContext['messages'][number];
const context = { settings: { mode: 'sandbox' as const, model: 'sandbox', connectionId: null }, locale: 'en' as const };
const message = ({ index, text }: { index: number; text: string }): Message => ({ id: 'm' + index, role: index % 2 ? 'assistant' : 'user', text });
const bytes = ({ value }: { value: object }) => Buffer.byteLength(JSON.stringify(value));

describe('chat history inside the context budget', () => {
 it('leaves a short chat unchanged', () => {
  const history = [message({ index: 0, text: 'question' }), message({ index: 1, text: 'answer' })];
  expect(fitContext({ context, history })).toEqual({ ...context, messages: history });
 });

 it.each([{ label: 'ASCII', text: 'x'.repeat(65_000) }, { label: 'multi-byte', text: '語'.repeat(30_000) }, { label: 'escaped', text: '"\n'.repeat(20_000) }])(
  'keeps the newest $label replies in order and says earlier ones were left out', ({ text }) => {
   const history = Array.from({ length: 6 }, (_, index) => message({ index, text }));
   const fitted = fitContext({ context, history }, { attachmentCount: 10 });
   expect(fitted.earlierOmitted).toBe(true);
   expect(fitted.messages.length).toBeGreaterThan(0);
   expect(fitted.messages).toEqual(history.slice(-fitted.messages.length));
   const attachments = Array.from({ length: 10 }, (_, index) => ({ path: 'p'.repeat(250) + index, name: '語'.repeat(251) + '.csv', kind: 'file' as const, size: 100_000_000 }));
   const workspaceTime = { nowIso: '2026-01-01T00:00:00.000Z', nowEpochMs: 1_767_225_600_000, timeZone: 'America/Argentina/ComodRivadavia', localDate: '2026-01-01', localWeekday: 'Wednesday' as const };
   expect(assistantContextSchema.safeParse({ ...fitted, attachments, workspaceTime }).success).toBe(true);
  });

 it('shortens a newest message that cannot fit alone without splitting a character', () => {
  const history = [message({ index: 0, text: 'question' }), message({ index: 1, text: 'start ' + '\u{1F600}'.repeat(32_700) + ' end' })];
  const fitted = fitContext({ context, history });
  expect(fitted.messages).toHaveLength(1);
  const text = fitted.messages[0]!.text;
  expect(text.startsWith('start ')).toBe(true);
  expect(text.endsWith(' end')).toBe(true);
  expect(text).toContain('left out to fit the size limit');
  expect(text).not.toMatch(/\p{Surrogate}/u);
  expect(bytes({ value: fitted })).toBeLessThanOrEqual(assistantContextMaxBytes);
  expect(fitted.earlierOmitted).toBe(true);
 });

 it('keeps 40 messages of a long chat and says earlier ones were left out', () => {
  const history = Array.from({ length: 42 }, (_, index) => message({ index, text: 'short' }));
  expect(fitContext({ context, history })).toEqual({ ...context, messages: history.slice(-40), earlierOmitted: true });
 });
});
