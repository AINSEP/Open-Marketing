import { expect, it } from 'vitest';
import { toolFailureDetailSchema } from '@open-marketing/contracts';
import { buildUiToolDefinitions, prepareUiSurface } from '../src/ui-tools.js';

const long = 'Stop scrolling and start glowing: our new serum is gentle enough for every single morning and strong enough to matter.';
const components = [
    { id: 'root', component: 'Row', children: ['a', 'b'] },
    { id: 'a', component: 'shadcn.card', title: 'Option A', content: long },
    { id: 'b', component: 'shadcn.card', title: 'Option B', content: long },
];

it('accepts a row of cards so short text options show side by side in full', () => {
    const prepared = prepareUiSurface({ surfaceId: 's', input: { components }, clock: { now: () => 0 }, ids: { next: () => 'x' } });
    expect(prepared.ok).toBe(true);
});

it('tells the assistant to use cards, not a one-row table, for options to pick between', () => {
    const tool = buildUiToolDefinitions({ runtime: null }).find(item => item.name.includes('render_ui'))!;
    expect(tool.description).toMatch(/side by side[^.]*shadcn\.card/i);
});

it.each([
    { kind: 'funnel', data: [{ day: 'Mon', revenue: 0 }], reason: 'a funnel chart needs a value above zero in column "revenue"' },
    { kind: 'heatmap', data: [{ day: 'Mon' }], reason: 'a heatmap chart needs at least one number to draw' },
    { kind: 'heatmap', data: [{ day: 'Mon', revenue: 'invalid' }], reason: 'data row 1, column "revenue" must be a finite number or null' },
    { kind: 'combo', data: [{ day: 'Mon', revenue: 5 }], reason: 'a combo chart needs at least two series: the first is drawn as bars, the second as a line' },
])('returns the Jini refusal for a malformed $kind chart', ({ kind, data, reason }) => {
    const components = [{ id: 'root', component: 'chart.spec', spec: { kind, categoryKey: 'day', series: [{ key: 'revenue' }], data } }];
    const message = 'Cannot draw this chart: ' + reason + '.';
    expect(prepareUiSurface({ surfaceId: 'surface', input: { components }, clock: { now: () => 0 }, ids: { next: () => 'unused' } }))
        .toMatchObject({ ok: false, error: { code: 'invalid_input', message } });
    expect(toolFailureDetailSchema.safeParse(message).success).toBe(true);
});

it('says what was wrong when the renderer rejects a component', () => {
    const rejected = prepareUiSurface({ surfaceId: 'surface', input: { components: [{ id: 'root', component: 'echarts.bar-chart' }] },
        clock: { now: () => 0 }, ids: { next: () => 'unused' } });
    expect(rejected).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('echarts.bar-chart') } });
});

it('tells the assistant to save a local preview source to Media', () => {
    const input = { components: [{ id: 'root', component: 'Image', url: 'file:///example/image.png' }] };
    expect(prepareUiSurface({ input, surfaceId: 'surface', clock: { now: () => 0 }, ids: { next: () => 'fixture' } }))
        .toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('media_import_file') } });
    input.components[0].url = '/api/media/example/content';
    expect(prepareUiSurface({ input, surfaceId: 'surface', clock: { now: () => 0 }, ids: { next: () => 'fixture' } })).toMatchObject({ ok: true });
});

it.each(['https://example.com/post.png', 'http://127.0.0.1:4000/api/media/example/content', 'data:image/png;base64,iVBORw0KGgo=',
  '//example.com/post.png', '/api/files/post.png', '/assets/post.png', '/api/media/example/content?size=small'])(
  'refuses %s before the chat card would show Image unavailable', url => {
    const components = [{ id: 'root', component: 'Image', url }];
    expect(prepareUiSurface({ input: { components }, surfaceId: 'surface', clock: { now: () => 0 }, ids: { next: () => 'fixture' } }))
      .toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('media_import_from_url') } });
  });
