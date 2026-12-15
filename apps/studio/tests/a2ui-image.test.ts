/** @vitest-environment jsdom */
/** An approved generation tells the assistant to show the saved file as an A2UI Image. Jini's chat card
 * has no Image renderer, so before OM registered one the owner saw "no renderer yet" instead of the picture. */
import { afterEach, expect, it } from 'vitest';
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { A2uiSurfaceCard, ChatSurfacesProvider } from '@jini-ai/chat/react';
import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { createLabCatalog } from '@jini-ai/protocol/a2ui';
import { createChartProviderRegistry } from '@jini-ai/ui/charts';
import type { InteractiveUiRegistry } from '@jini-ai/ui/interactive-ui';
import { reportRegistry } from '../src/features/chart-providers/index.js';
import { withImage } from '../src/widgets/om-chat/A2uiImage.js';

afterEach(cleanup);
const catalogId = createLabCatalog({}).catalogId;
const imageSurface = ({ url }: { url: string }) => [
  { version: 'v1.0', createSurface: { surfaceId: 'photo', catalogId } },
  { version: 'v1.0', updateComponents: { surfaceId: 'photo', components: [
    { id: 'root', component: 'Image', url, description: 'Dewy Skin Tint bottle on beige', fit: 'contain', variant: 'largeFeature' }] } },
];

function show({ registry, url }: { registry: InteractiveUiRegistry; url: string }) {
  const surfaces = { mcpUi: { Host: () => null }, interactiveUi: { defaultRegistry: registry },
    a2ui: { catalogFromRegistry: buildA2uiCatalogFromRegistry } };
  const card = createElement(A2uiSurfaceCard, { events: imageSurface({ url }), runId: 'run', registry,
    onAgentAction: async () => ({ ok: true }), clock: { nowMs: () => 0 } } as never);
  return render(createElement(ChatSurfacesProvider, { surfaces } as never, card)).container;
}
const omRegistry = () => reportRegistry({ providers: createChartProviderRegistry({ providers: [] }), siteProvider: 'echarts' });

it('reproduces the gap: the chart registry alone cannot draw an Image', () => {
  expect(show({ registry: omRegistry(), url: '/api/media/m1/content' }).textContent).toMatch(/no renderer yet/);
});

it('shows an image saved in Media inline in the chat', () => {
  const view = show({ registry: withImage(omRegistry()), url: '/api/media/f824ca5d-116e/content' });
  const image = view.querySelector('img')!;
  expect(view.textContent).not.toMatch(/no renderer yet/);
  expect(image.getAttribute('src')).toBe('/api/media/f824ca5d-116e/content');
  expect(image.getAttribute('alt')).toBe('Dewy Skin Tint bottle on beige');
  expect(image.className).toContain('a2ui-image-largeFeature');
  expect(image.style.objectFit).toBe('contain');
});

it('refuses an image from outside Media, so nothing loads from a third party', () => {
  const view = show({ registry: withImage(omRegistry()), url: 'https://tracker.example/pixel.png' });
  expect(view.querySelector('img')).toBeNull();
  expect(view.textContent).toMatch(/Only images saved in Media/);
});
