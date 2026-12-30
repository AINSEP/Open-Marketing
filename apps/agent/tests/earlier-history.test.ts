import { describe, expect, it } from 'vitest';
import { nativePrompt } from '../src/runtime/cli-session.js';
import { earlierHistoryNote } from '../src/runtime/model.js';

const messages = [{ id: 'm1', role: 'user' as const, text: 'earlier question' }];
const turn = { system: 'system', screen: '', drawing: '', userTurn: 'next', attachments: '' };

describe('a chat whose older messages were left out', () => {
 it('adds a note only when the model does not see the whole chat', () => {
  expect(earlierHistoryNote({ context: {} })).toBe('');
  expect(earlierHistoryNote({ context: { earlierOmitted: true } })).toContain('left out');
 });

 it('puts the note before the transcript of a fresh CLI session, never a resumed one', () => {
  const historyNote = earlierHistoryNote({ context: { earlierOmitted: true } });
  const fresh = nativePrompt({ ...turn, messages, historyNote });
  expect(fresh.prompt).toBe(['system', historyNote, 'user: earlier question', 'user: next'].join('\n\n'));
  const resume = { sessionRef: 'session', sessionKey: 'a'.repeat(64), systemDigest: fresh.systemDigest, screenDigest: fresh.screenDigest };
  expect(nativePrompt({ ...turn, messages, historyNote, resume }).prompt).toBe('user: next');
 });
 it('reports CLI omissions and keeps both ends of an oversized newest message within the byte budget', () => {
  const newest = { id: 'm2', role: 'assistant' as const, text: 'First ' + '😀'.repeat(200) + ' last' };
  const prompt = nativePrompt({ ...turn, messages: [...messages, newest], maxBytes: 256 }).prompt;
  expect(prompt).toContain('earlier messages');
  expect(prompt).toContain('assistant: First');
  expect(prompt).toContain(' last');
  expect(prompt).not.toContain('earlier question');
  expect(prompt).not.toContain('�');
  expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(256);
 });

});

it('explains when the current message cannot fit in the CLI prompt', () => {
 expect(() => nativePrompt({ ...turn, messages, userTurn: '😀'.repeat(20), maxBytes: 64 })).toThrow(expect.objectContaining({
  code: 'unavailable', category: 'cli_failed',
  detail: 'This message and its context are too large for the selected runtime. Shorten the message, remove attachments, or choose another runtime.',
 }));
});
