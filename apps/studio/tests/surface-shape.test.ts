import { expect, it } from 'vitest';
import { surfaceShape } from '../src/widgets/om-chat/surface-shape.rules.js';

const drawn = (...parts: readonly Record<string, unknown>[]) => [
  { version: 'v1.0', createSurface: { surfaceId: 's', catalogId: 'c' } },
  { version: 'v1.0', updateComponents: { surfaceId: 's', components: [{ id: 'root', component: 'Column', children: parts.map((_, index) => 'p' + index) },
    ...parts.map((part, index) => ({ id: 'p' + index, ...part }))] } },
];
const chart = (kind: string) => ({ component: 'chart.spec', spec: { kind } });
const note = { component: 'Text', text: 'Source: saved results.' };
const card = { component: 'shadcn.card', title: '12' };

it.each(['pie', 'funnel'])('names a lone %s, with or without a note', kind => {
  expect(surfaceShape({ messages: drawn(chart(kind)) })).toBe(kind);
  expect(surfaceShape({ messages: drawn(chart(kind), note) })).toBe(kind);
  expect(surfaceShape({ messages: drawn({ component: 'recharts.' + kind + '-chart' }) })).toBe(kind);
});

it('calls charts with axes, tables, card sets, text and mixed surfaces wide', () => {
  for (const messages of [drawn(chart('combo')), drawn(chart('heatmap')), drawn({ component: 'shadcn.data-table' }),
    drawn(card, card, card), drawn(chart('pie'), chart('funnel')), drawn(note), []]) {
    expect(surfaceShape({ messages })).toBe('wide');
  }
});
