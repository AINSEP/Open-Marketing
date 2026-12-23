import { expect, it } from 'vitest';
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

it('names the metric column when a heatmap has no numeric values', () => {
    const components = [{ id: 'root', component: 'chart.spec', spec: {
        kind: 'heatmap', categoryKey: 'day', series: [{ key: 'revenue' }],
        data: [{ day: '2026-12-19', channel: 'Search' }],
    } }];
    expect(prepareUiSurface({ surfaceId: 'surface', input: { components }, clock: { now: () => 0 }, ids: { next: () => 'unused' } }))
        .toMatchObject({ ok: false, error: { code: 'invalid_input', message: 'Heatmap column "revenue" must contain numeric values.' } });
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
