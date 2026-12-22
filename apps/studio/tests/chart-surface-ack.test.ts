// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { SurfaceAcknowledgement } from '@open-marketing/contracts';
import { useA2uiSurface, type A2uiSurfaceProps } from '../src/widgets/om-chat/A2uiSurface.hooks.js';

afterEach(cleanup);

const surface: A2uiSurfaceProps['surface'] = {
    type: 'a2ui', version: 'v1.0', surfaceId: 'weekly-spend', runId: 'run', invocationId: 'invocation', frontendSessionId: 'studio',
    messages: [
        { version: 'v1.0', createSurface: { surfaceId: 'weekly-spend', catalogId: 'studio', dataModel: {} } },
        { version: 'v1.0', updateComponents: { surfaceId: 'weekly-spend', components: [{
            id: 'root', component: 'chart.spec', spec: { kind: 'bar', categoryKey: 'week',
                series: [{ key: 'spend', label: 'Spend (USD)' }], data: [{ week: '2026-12-01', spend: 98.15 }] },
        }] } },
    ],
};

function RoutedChart({ props, placement }: { props: A2uiSurfaceProps; placement: 'chat' | 'playground' }) {
    const model = useA2uiSurface({ props });
    const ready = placement === 'playground';
    return createElement('section', { className: ready ? 'playground-render-target' : undefined },
        createElement('div', { key: placement, ref: model.root },
            createElement('article', { 'data-a2ui-surface-id': surface.surfaceId },
                createElement('div', { className: 'jini-chart-host', 'aria-busy': !ready },
                    createElement('div', { 'data-chart-fallback': '', hidden: ready }),
                    ready && createElement('canvas', { 'data-om-chart-provider': 'plugin.echarts' })))));
}

it('sends the renderer result after its card moves, even while delivery acknowledgement is pending', async () => {
    const delivered = Promise.withResolvers<{ ok: true; value: undefined }>();
    const acknowledgeSurface = vi.fn(({ result }: { result: SurfaceAcknowledgement }) => result.status === 'sent'
        ? delivered.promise : Promise.resolve({ ok: true as const, value: undefined }));
    const props: A2uiSurfaceProps = { surface, api: { acknowledgeSurface } as unknown as A2uiSurfaceProps['api'],
        runtime: { clock: { now: () => 1000 } } as unknown as A2uiSurfaceProps['runtime'], streaming: true, succeeded: false };
    const view = render(createElement(RoutedChart, { props, placement: 'chat' }));
    expect(acknowledgeSurface).toHaveBeenCalledWith({ result: expect.objectContaining({ status: 'sent' }) });
    view.rerender(createElement(RoutedChart, { props, placement: 'playground' }));
    await waitFor(() => expect(acknowledgeSurface).toHaveBeenCalledWith({ result: expect.objectContaining({
        status: 'rendered', placement: 'playground', charts: [{ renderer: 'plugin.echarts' }],
    }) }));
    delivered.resolve({ ok: true, value: undefined });
});
