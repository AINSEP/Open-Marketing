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

it('filters the configured home after assignments at every stream boundary', () => {
 const localHome = ['', 'fixture', 'sample user'].join('/');
 const text = '~~~text\nroot=' + localHome + '\noutput=' + localHome + '/report\nexample=' + localHome + '-example/report\n~~~';
 for (let index = 0; index <= text.length; index++) {
  const filter = createReplyFilter({ tools: [], localHome });
  const result = filter.push({ text: text.slice(0, index) }) + filter.push({ text: text.slice(index) }) + filter.flush();
  expect(result).toBe('~~~text\nroot=\noutput=\nexample=' + localHome + '-example/report\n~~~');
 }
});

it('filters a file URL using slash separators for a drive-based home', () => {
 const localHome = ['Z:', 'fixture', 'sample'].join('\\');
 const filter = createReplyFilter({ tools: [], localHome });
 const url = 'file:///' + localHome.replaceAll('\\', '/') + '/report';
 const result = [...('~~~text\n' + url + '\n~~~')].map(text => filter.push({ text })).join('') + filter.flush();
 expect(result).toBe('~~~text\n\n~~~');
});

it('drops every argument group of a leaked call at every stream boundary', () => {
 const call = 'visualize{}{"path":"/Users/someone/work/chart.html"}{}';
 const text = 'Drawing it. ' + call + ' Done {kept}.';
 for (let index = 0; index <= text.length; index++) {
  const filter = createReplyFilter({ tools: [] });
  const result = filter.push({ text: text.slice(0, index) }) + filter.push({ text: text.slice(index) }) + filter.flush();
  expect(result).toBe('Drawing it.  Done {kept}.');
 }
});

it('drops a directive wrapped in private-use characters and stops an unclosed one at its line', () => {
 const directive = '\uE200visualize\uE202{"path":"/Users/someone/work/chart.html"}\uE201';
 const text = 'Drawing it. ' + directive + ' Done.\n\uE200visualize\uE202unclosed\nNext line.';
 for (let index = 0; index <= text.length; index++) {
  const filter = createReplyFilter({ tools: [] });
  const result = filter.push({ text: text.slice(0, index) }) + filter.push({ text: text.slice(index) }) + filter.flush();
  expect(result).toBe('Drawing it.  Done.\n\nNext line.');
 }
});

it('turns a link to a file on this computer into its label at every stream boundary', () => {
 const localHome = '/home/fixture';
 for (const [text, expected] of [
  ['See [the graphic](/home/fixture/graphics/post.png) now', 'See the graphic now'],
  ['![the post](/home/fixture/My Art/post (1).png) ready', 'the post ready'],
  ['[the post](</home/fixture/My Art/post.png>)', 'the post'],
  ['[the post](file:///home/fixture/post.png)', 'the post'],
  ['[the post](~/Art/post.png)', 'the post'],
  ['[the post](/tmp/out/post.png)', 'the post'],
  ['[the post](sandbox:/mnt/data/post.png)', 'the post'],
  ['[the post](graphics/post.png "Post")', 'the post'],
  ['Done: [/home/fixture/post.png](/home/fixture/post.png).', 'Done: .'],
 ]) {
  for (let index = 0; index <= text.length; index++) {
   const filter = createReplyFilter({ tools: [], localHome });
   const result = filter.push({ text: text.slice(0, index) }) + filter.push({ text: text.slice(index) }) + filter.flush();
   expect(result).toBe(expected);
  }
 }
});

it('keeps Media, web and Studio links, brackets and exclamations', () => {
 const text = 'Ready! [a](/api/media/item/content) ![b](/api/media/item/content) [c](https://example.com/a.png) [d](/media) [1] and [e](/home/pricing) [f](#top)!';
 for (let index = 0; index <= text.length; index++) {
  const filter = createReplyFilter({ tools: [], localHome: '/home/fixture' });
  expect(filter.push({ text: text.slice(0, index) }) + filter.push({ text: text.slice(index) }) + filter.flush()).toBe(text);
 }
});

it('leaves a link example inside a fence alone', () => {
 const text = '```md\n[a](graphics/post.png)\n```';
 const filter = createReplyFilter({ tools: [], localHome: '/home/fixture' });
 expect(filter.push({ text }) + filter.flush()).toBe(text);
});
