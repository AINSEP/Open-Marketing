import { expect, it, vi } from 'vitest';
import type { SurfaceAcknowledgement } from '@open-marketing/contracts';
import { createLiveChartSurfaces } from '../src/chart-surfaces.js';
import { prepareUiSurface } from '../src/ui-tools.js';

const chart = { id: 'chart', component: 'recharts.bar-chart',
    data: [{ name: 'A', clicks: 23 }, { name: 'B', clicks: 7 }], categoryKey: 'name', valueKey: 'clicks',
};
const note = { id: 'note', component: 'Text', text: 'Remove only this note' };
const source = { id: 'source', component: 'Text', text: 'Source: fixture' };
const root = { id: 'root', component: 'Column', children: ['chart', 'note', 'source'] };
const receipt: SurfaceAcknowledgement = {
    status: 'rendered', surfaceId: 'surface', invocationId: 'invocation',
    runId: 'run-one', frontendSessionId: 'frontend', placement: 'playground', charts: [{ renderer: 'fixture' }],
};
const edit = { action: 'remove_note', surfaceId: 'surface', componentId: 'note', revision: 1 } as const;

function fixture() {
    const surfaces = createLiveChartSurfaces();
    const prepared = prepareUiSurface({ surfaceId: 'surface', input: { components: [root, chart, note, source] },
        clock: { now: () => 0 }, ids: { next: () => 'unused' } });
    if (!prepared.ok) throw new Error(prepared.error.message);
    surfaces.remember({ conversationId: 'thread', messages: prepared.value, result: receipt });
    const replace = vi.fn(async () => ({ ok: true as const, value: { ...receipt, invocationId: 'new-invocation', runId: 'run-two' } }));
    return { surfaces, replace };
}

it('replaces one note by ID without changing the chart or source and returns the renderer readback', async () => {
    const { surfaces, replace } = fixture();
    expect(surfaces.read({ conversationId: 'thread' })).toMatchObject({ ok: true, value: { revision: 1, text: [
        { id: 'note', text: note.text }, { id: 'source', text: source.text },
    ] } });
    expect(await surfaces.removeNote({ conversationId: 'thread', edit, replace })).toMatchObject({ ok: true, value: {
        surfaceId: 'surface', revision: 2, placement: 'playground', charts: [{ renderer: 'fixture' }], runId: 'run-two',
    } });
    expect(replace).toHaveBeenCalledExactlyOnceWith({ surfaceId: 'surface', components: [
        { ...root, children: ['chart', 'source'] }, chart, source,
    ] });
    expect(surfaces.read({ conversationId: 'thread' })).toMatchObject({ ok: true, value: { revision: 2, text: [
        { id: 'source', text: source.text },
    ] } });
});

it('refuses a different conversation, stale revision, or an attempted chart removal before delivery', async () => {
    const { surfaces, replace } = fixture();
    expect(surfaces.read({ conversationId: 'another-thread' })).toMatchObject({ ok: false });
    expect(await surfaces.removeNote({ conversationId: 'another-thread', edit, replace })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await surfaces.removeNote({ conversationId: 'thread', edit: { ...edit, revision: 2 }, replace })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await surfaces.removeNote({ conversationId: 'thread', edit: { ...edit, componentId: 'chart' }, replace })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(replace).not.toHaveBeenCalled();
});

it('does not issue another edit or claim readback when renderer completion is unconfirmed', async () => {
    const { surfaces } = fixture();
    const pending = Promise.withResolvers<{ ok: true; value: SurfaceAcknowledgement }>();
    const replace = vi.fn(() => pending.promise);
    const first = surfaces.removeNote({ conversationId: 'thread', edit, replace });
    expect(await surfaces.removeNote({ conversationId: 'thread', edit, replace })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    pending.resolve({ ok: true, value: { status: 'sent', surfaceId: 'surface', invocationId: 'new-invocation',
        runId: 'run-two', frontendSessionId: 'frontend' } });
    expect(await first).toMatchObject({ ok: false });
    expect(surfaces.read({ conversationId: 'thread' })).toMatchObject({ ok: false });
    expect(replace).toHaveBeenCalledOnce();
});
