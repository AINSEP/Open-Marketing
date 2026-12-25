import { expect, it } from 'vitest';
import { createReplyFilter } from '../src/runtime/reply-filter.js';

it('drops split local paths and raw tool calls but preserves fenced examples and Media links', () => {
 const filter = createReplyFilter({ tools: ['another_tool'] });
 const code = '```text\nvisualize{"path":"~/example.png"}\n```';
 const chunks = ['Preview: vis', 'ualize{"path":"file:///ex', 'ample.png","nested":{"test":"}"}}\n',
  'om_browser_', 'look{"tabId":"sample"}', 'Wrote /Us', 'ers/example/result.png\n[Saved file](/api/media/item/content)\n', code.slice(0, 2), code.slice(2)];
 const result = chunks.map(text => filter.push({ text })).join('') + filter.flush();
 expect(result).toBe('Preview: \nWrote \n[Saved file](/api/media/item/content)\n' + code);
});

it('keeps website addresses that look like folders', () => {
 const filter = createReplyFilter({ tools: [] });
 const report = 'Top pages: /home/pricing had 40 visits, /users/list had 12 and /root/about had 3.';
 expect(filter.push({ text: report }) + filter.flush()).toBe(report);
});

it('drops paths beneath the host home without hiding site routes', () => {
 const localHome = '/home/fixture';
 const filter = createReplyFilter({ tools: [], localHome });
 const chunks = ['Created /ho', 'me/fixture/report.pdf. See /home/pricing.'];
 const result = chunks.map(text => filter.push({ text })).join('') + filter.flush();
 expect(result).toBe('Created  See /home/pricing.');
});

it('drops the host path inside a split fenced block while keeping generic examples', () => {
 const filter = createReplyFilter({ tools: [], localHome: '/home/fixture' });
 const chunks = ['```text\nReport: "file:///ho', 'me/fixture/report.pdf"\nExample: ~/report.pdf\n', '``', '`\nDone'];
 const result = chunks.map(text => filter.push({ text })).join('') + filter.flush();
 expect(result).toBe('```text\nReport: ""\nExample: ~/report.pdf\n```\nDone');
});
