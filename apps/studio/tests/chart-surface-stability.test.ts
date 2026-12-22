// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { A2uiSurfaceProps } from '../src/widgets/om-chat/A2uiSurface.hooks.js';
import { A2uiSurface } from '../src/widgets/om-chat/A2uiSurface.js';

const routed = vi.hoisted(() => vi.fn(() => null));
vi.mock('@jini-ai/chat/react/components/RoutedA2uiSurfaceCard', () => ({ RoutedA2uiSurfaceCard: routed }));
vi.mock('../src/widgets/om-chat/A2uiSurface.hooks.js', async () => {
    const { createContext } = await import('react');
    return { SurfaceRenderContext: createContext(null), useA2uiSurface: () => ({ clock: { nowMs: () => 1000 } }),
        useSurfaceChartRegistry: () => ({}) };
});
afterEach(cleanup);

it('does not rerender a finished chart surface when the transcript parent updates', () => {
    const props = {
        api: {} as A2uiSurfaceProps['api'],
        runtime: {} as A2uiSurfaceProps['runtime'],
        streaming: false, succeeded: true, acknowledgementEnabled: false,
        surface: { type: 'a2ui', version: 'v1.0', surfaceId: 'weekly-spend', runId: 'run', invocationId: 'invocation', frontendSessionId: 'studio',
            messages: [{ version: 'v1.0', createSurface: { surfaceId: 'weekly-spend', catalogId: 'studio', dataModel: {} } }] },
    } satisfies A2uiSurfaceProps;
    const view = render(createElement(A2uiSurface, props));
    expect(routed).toHaveBeenCalledTimes(1);
    view.rerender(createElement(A2uiSurface, { ...props }));
    expect(routed).toHaveBeenCalledTimes(1);
});
