// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createHttpStudioApi } from '../src/shared/api/index.js';
import { ObservabilityPage } from '../src/pages/observability/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

it('shows saved usage events read through the page data port', async () => {
  const { props } = testStudio();
  const fetch = vi.fn(async (url: Parameters<typeof globalThis.fetch>[0]) => Response.json(String(url).includes('/data/product-usage')
    ? { rows: [{ name: 'campaign_created', count: 3, firstSeenAt: 0, lastSeenAt: 1000, sampled: false }], truncated: false, recording: true }
    : { rows: [], truncated: false }));
  const { diagnostics } = createHttpStudioApi({ baseUrl: 'http://localhost', runtime: props.runtime, observer: { observe() {} }, fetch });
  render(createElement(ObservabilityPage, { api: { ...props.api, diagnostics }, runtime: props.runtime }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Product usage' }));
  expect(await screen.findByText('campaign_created')).toBeTruthy();
  expect(screen.queryByText('Recording is off.')).toBeNull();
});
