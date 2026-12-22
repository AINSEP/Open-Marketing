import { expect, it, vi } from 'vitest';
import type { SurfaceAcknowledgement } from '@open-marketing/contracts';
import { chartSurfaceInputSchema, createLiveChartSurfaces } from '../src/chart-surfaces.js';
import { prepareUiSurface } from '../src/ui-tools.js';

const chart = { id: 'chart', component: 'recharts.bar-chart',
    data: [{ name: 'A', clicks: 23 }, { name: 'B', clicks: 7 }], categoryKey: 'name', valueKey: 'clicks',
};
const neutralChart = { id: 'chart', component: 'chart.spec', spec: { kind: 'bar',
    data: [{ name: 'A', clicks: 23, visits: 30 }], categoryKey: 'name', series: [{ key: 'clicks' }, { key: 'visits' }],
} };
const note = { id: 'note', component: 'Text', text: 'Remove only this note' };
const source = { id: 'source', component: 'Text', text: 'Source: fixture' };
const root = { id: 'root', component: 'Column', children: ['chart', 'note', 'source'] };
const receipt: SurfaceAcknowledgement = {
    status: 'rendered', surfaceId: 'surface', invocationId: 'invocation',
    runId: 'run-one', frontendSessionId: 'frontend', placement: 'playground', charts: [{ renderer: 'fixture' }],
};
const edit = { action: 'remove_note', surfaceId: 'surface', componentId: 'note', revision: 1 } as const;

function fixture({ chartNode = chart }: { chartNode?: typeof chart | typeof neutralChart } = {}) {
    const surfaces = createLiveChartSurfaces();
    const prepared = prepareUiSurface({ surfaceId: 'surface', input: { components: [root, chartNode, note, source] },
        clock: { now: () => 0 }, ids: { next: () => 'unused' } });
    if (!prepared.ok) throw new Error(prepared.error.message);
    surfaces.remember({ conversationId: 'thread', messages: prepared.value, result: receipt });
    const replace = vi.fn(async () => ({ ok: true as const, value: { ...receipt, invocationId: 'new-invocation', runId: 'run-two' } }));
    return { surfaces, replace };
}

it.each([chart, neutralChart])('replaces one note beside $component and returns the renderer readback', async chartNode => {
    const { surfaces, replace } = fixture({ chartNode });
    expect(surfaces.read({ conversationId: 'thread' })).toMatchObject({ ok: true, value: { revision: 1, text: [
        { id: 'note', text: note.text }, { id: 'source', text: source.text },
    ] } });
    expect(await surfaces.applyEdit({ conversationId: 'thread', edit, replace })).toMatchObject({ ok: true, value: {
        surfaceId: 'surface', revision: 2, placement: 'playground', charts: [{ renderer: 'fixture' }], runId: 'run-two',
    } });
    expect(replace).toHaveBeenCalledExactlyOnceWith({ surfaceId: 'surface', components: [
        { ...root, children: ['chart', 'source'] }, chartNode, source,
    ] });
    expect(surfaces.read({ conversationId: 'thread' })).toMatchObject({ ok: true, value: { revision: 2, text: [
        { id: 'source', text: source.text },
    ] } });
});

it('refuses a different conversation, stale revision, or an attempted chart removal before delivery', async () => {
    const { surfaces, replace } = fixture();
    expect(surfaces.read({ conversationId: 'another-thread' })).toMatchObject({ ok: false });
    expect(await surfaces.applyEdit({ conversationId: 'another-thread', edit, replace })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await surfaces.applyEdit({ conversationId: 'thread', edit: { ...edit, revision: 2 }, replace })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await surfaces.applyEdit({ conversationId: 'thread', edit: { ...edit, componentId: 'chart' }, replace })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(replace).not.toHaveBeenCalled();
});

it('does not issue another edit or claim readback when renderer completion is unconfirmed', async () => {
    const { surfaces } = fixture();
    const pending = Promise.withResolvers<{ ok: true; value: SurfaceAcknowledgement }>();
    const replace = vi.fn(() => pending.promise);
    const first = surfaces.applyEdit({ conversationId: 'thread', edit, replace });
    expect(await surfaces.applyEdit({ conversationId: 'thread', edit, replace })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    pending.resolve({ ok: true, value: { status: 'sent', surfaceId: 'surface', invocationId: 'new-invocation',
        runId: 'run-two', frontendSessionId: 'frontend' } });
    expect(await first).toMatchObject({ ok: false });
    expect(surfaces.read({ conversationId: 'thread' })).toMatchObject({ ok: false });
    expect(replace).toHaveBeenCalledOnce();
});

it('undoes the last chart edit in place at the current revision in the same conversation', async () => {
    const { surfaces, replace } = fixture();
    await surfaces.applyEdit({ conversationId: 'thread', edit, replace });
    const undo = { action: 'undo', surfaceId: 'surface', revision: 2 } as const;
    expect(chartSurfaceInputSchema.safeParse(undo).success).toBe(true);
    expect(await surfaces.applyEdit({ conversationId: 'another-thread', edit: undo, replace })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await surfaces.applyEdit({ conversationId: 'thread', edit: { ...undo, revision: 1 }, replace })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(replace).toHaveBeenCalledOnce();
    expect(await surfaces.applyEdit({ conversationId: 'thread', edit: undo, replace })).toMatchObject({ ok: true, value: {
        surfaceId: 'surface', revision: 3, placement: 'playground', charts: [{ renderer: 'fixture' }],
    } });
    expect(replace).toHaveBeenLastCalledWith({ surfaceId: 'surface', components: [root, chart, note, source] });
    expect(surfaces.read({ conversationId: 'thread' })).toMatchObject({ ok: true, value: { revision: 3, text: [
        { id: 'note', text: note.text }, { id: 'source', text: source.text },
    ] } });
    expect(await surfaces.applyEdit({ conversationId: 'thread', edit: { ...undo, revision: 3 }, replace })).toMatchObject({ ok: false });
    expect(replace).toHaveBeenCalledTimes(2);
});

it('replaces the whole chart in place for a follow-up such as "show it as a line chart"', async () => {
    const { surfaces, replace } = fixture();
    const line = { ...chart, component: 'recharts.line-chart' };
    const components = [root, line, note, source];
    const input = { action: 'replace', surfaceId: 'surface', revision: 1, components } as const;
    expect(chartSurfaceInputSchema.safeParse(input).success).toBe(true);
    expect(await surfaces.applyEdit({ conversationId: 'thread', edit: input, replace })).toMatchObject({ ok: true, value: { surfaceId: 'surface', revision: 2 } });
    expect(replace).toHaveBeenCalledExactlyOnceWith({ surfaceId: 'surface', components });
    expect(surfaces.read({ conversationId: 'thread' })).toMatchObject({ ok: true, value: { revision: 2, canUndo: true } });
});

it('restores an acknowledged chart and its last edit from saved tool events', async () => {
    const surfaces = createLiveChartSurfaces();
    await surfaces.restore({ conversationId: 'thread', operations: [
        { call: { name: 'assistant_render_ui', operationId: 'draw', input: { components: [root, neutralChart, note, source] } },
            result: { status: 'completed', output: receipt } },
        { call: { name: 'assistant_chart_surface', operationId: 'edit', input: edit },
            result: { status: 'completed', output: { ...receipt, invocationId: 'edit-receipt', runId: 'run-two', revision: 2 } } },
    ] });
    expect(surfaces.read({ conversationId: 'thread' })).toMatchObject({ ok: true, value: {
        surfaceId: 'surface', revision: 2, canUndo: true, text: [{ id: 'source', text: source.text }],
    } });
    expect(surfaces.read({ conversationId: 'other' }).ok).toBe(false);
    const replace = vi.fn(async () => ({ ok: true as const, value: { ...receipt, runId: 'run-three' } }));
    await expect(surfaces.applyEdit({ conversationId: 'thread', edit: { action: 'undo', surfaceId: 'surface', revision: 2 }, replace }))
        .resolves.toMatchObject({ ok: true, value: { surfaceId: 'surface', revision: 3 } });
    expect(replace).toHaveBeenCalledWith({ surfaceId: 'surface', components: [root, neutralChart, note, source] });
});
