import { expect, it } from 'vitest';
import type { ToolResultPayload } from '@open-marketing/contracts';
import { savedToolRequest, savedToolResult } from '../src/runtime/saved-tool-result.js';

const fullHistory = 1_048_576;
type Completed = Extract<ToolResultPayload['result'], { status: 'completed' }>;

function completed({ output }: Pick<Completed, 'output'>): ToolResultPayload {
 return { type: 'tool_result', operationId: 'operation', result: { status: 'completed', output } };
}

it('keeps a big result whole while it fits', () => {
 const payload = completed({ output: { content: 'x'.repeat(100_000) } });
 expect(savedToolResult({ payload, usedBytes: 0 })).toEqual({ payload, bytes: 100_014 });
});

it('keeps a small result whole however long the answer is', () => {
 const payload = completed({ output: { state: 'open', conversationId: 'chat' } });
 expect(savedToolResult({ payload, usedBytes: fullHistory }).payload).toEqual(payload);
});

it('cuts long text and keeps every other field of a big result', () => {
 const payload = completed({ output: { rows: 3, tags: ['a', null], file: { name: 'orders.csv', content: 'x'.repeat(5000) } } });
 expect(savedToolResult({ payload, usedBytes: fullHistory }).payload.result).toEqual({ status: 'completed', output: {
  rows: 3, tags: ['a', null], file: { name: 'orders.csv',
   content: 'x'.repeat(1024) + '\n[Shortened in saved history: kept 1,024 of 5,000 characters]' } } });
});

it('saves a preview when many short values are still too big', () => {
 const output = Array.from({ length: 2000 }, (_, index) => ({ id: index, name: 'Order ' + index }));
 const saved = savedToolResult({ payload: completed({ output }), usedBytes: fullHistory });
 expect(saved.payload.result).toEqual({ status: 'completed', output: { preview: expect.stringMatching(/^\[\{"id":0,.*\n\[Shortened in saved history: kept 1,024 of [\d,]+ characters\]$/su) } });
 expect(saved.bytes).toBeLessThan(4096);
});

it('keeps credential values out of a preview, where field names no longer hide them', () => {
 const input = { password: 'hunter2-value', rows: Array.from({ length: 2000 }, (_, index) => ({ id: index, name: 'Order ' + index })) };
 const saved = savedToolRequest({ payload: { type: 'tool_requested', call: { operationId: 'operation', name: 'om_import', input } }, usedBytes: fullHistory });
 expect(saved.payload.call.input).toEqual({ preview: expect.stringContaining('"password":"[hidden]"') });
 expect(JSON.stringify(saved.payload)).not.toContain('hunter2-value');
});

it('does not split a character in two when it cuts text', () => {
 const saved = savedToolResult({ payload: completed({ output: 'x' + '\u{1F600}'.repeat(2000) }), usedBytes: fullHistory });
 const { output } = saved.payload.result as Completed;
 expect(String(output)).toMatch(/^x\u{1F600}{511}\n\[Shortened in saved history: kept 1,023 of 4,001 characters\]$/u);
});

it('leaves a failed result alone', () => {
 const payload: ToolResultPayload = { type: 'tool_result', operationId: 'operation', result: { status: 'failed', error: { code: 'unavailable', message: 'Authentication is required for this tool.' } } };
 expect(savedToolResult({ payload, usedBytes: fullHistory })).toEqual({ payload, bytes: 0 });
});
