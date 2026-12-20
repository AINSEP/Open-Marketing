/** @vitest-environment jsdom */
/** The chat card can show files saved in Media after the host approves the resolved URL. */
import { afterEach, expect, it } from 'vitest';
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { A2uiSurfaceCard, ChatSurfacesProvider } from '@jini-ai/chat/react';
import { createLabCatalog } from '@jini-ai/protocol/a2ui';
import { createChartProviderRegistry } from '@jini-ai/ui/charts';
import type { InteractiveUiRegistry } from '@jini-ai/ui/interactive-ui';
import { reportRegistry } from '../src/features/chart-providers/index.js';
import { chatSurfaces } from '../src/widgets/om-chat/OMChatPane.js';

afterEach(cleanup);
const catalogId = createLabCatalog({}).catalogId;
const imageSurface = ({ url }: { url: string }) => [
  { version: 'v1.0', createSurface: { surfaceId: 'photo', catalogId } },
  { version: 'v1.0', updateComponents: { surfaceId: 'photo', components: [
    { id: 'root', component: 'Image', url, description: 'Dewy Skin Tint bottle on beige', fit: 'contain', variant: 'largeFeature' }] } },
];

function show({ registry, url, approveMedia = true }: { registry: InteractiveUiRegistry; url: string; approveMedia?: boolean }) {
  const { allowImageUrl, catalogFromRegistry } = chatSurfaces.a2ui;
  const surfaces = { ...chatSurfaces, interactiveUi: { defaultRegistry: registry },
    a2ui: { catalogFromRegistry, ...(approveMedia ? { allowImageUrl } : {}) } };
  const card = createElement(A2uiSurfaceCard, { events: imageSurface({ url }), runId: 'run', registry,
    onAgentAction: async () => ({ ok: true }), clock: { nowMs: () => 0 } } as never);
  return render(createElement(ChatSurfacesProvider, { surfaces } as never, card)).container;
}
const omRegistry = () => reportRegistry({ providers: createChartProviderRegistry({ providers: [] }), siteProvider: 'echarts' });

it('refuses an image until the host supplies an approval policy', () => {
  const view = show({ registry: omRegistry(), url: '/api/media/m1/content', approveMedia: false });
  expect(view.querySelector('img')).toBeNull();
  expect(view.querySelector('[data-a2ui-status="image-refused"]')?.textContent).toBe('Image unavailable');
});

it('shows an image saved in Media inline in the chat', () => {
  const view = show({ registry: omRegistry(), url: '/api/media/f824ca5d-116e/content' });
  const image = view.querySelector('img')!;
  expect(view.querySelector('[data-a2ui-status="image-refused"]')).toBeNull();
  expect(image.getAttribute('src')).toBe('/api/media/f824ca5d-116e/content');
  expect(image.getAttribute('alt')).toBe('Dewy Skin Tint bottle on beige');
  expect(image.className).toContain('a2ui-image-largeFeature');
  expect(image.style.objectFit).toBe('contain');
});

it('refuses an image from outside Media, so nothing loads from a third party', () => {
  const view = show({ registry: omRegistry(), url: 'https://tracker.example/pixel.png' });
  expect(view.querySelector('img')).toBeNull();
  expect(view.querySelector('[data-a2ui-status="image-refused"]')?.textContent).toBe('Image unavailable');
});
