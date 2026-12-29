import { expect, it } from 'vitest';
import { createReplyLimit } from '../src/runtime/reply-limit.js';

it('preserves an exact-length reply with a split emoji at the buffered boundary', () => {
 const limit = createReplyLimit({});
 const notice = '\n\nThis reply was cut off because it reached the 65,536-character limit.';
 const prefix = 'a'.repeat(65_536 - notice.length - 1);
 const tail = 'b'.repeat(notice.length - 1);

 expect(limit.push({ text: prefix + '\uD83D' })).toBe(prefix);
 expect(limit.push({ text: '\uDE00' + tail })).toBe('');
 expect(limit.flush()).toBe('😀' + tail);
 expect(limit.truncated()).toBe(false);
});
