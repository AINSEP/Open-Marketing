/** @vitest-environment jsdom */
import { cleanup, screen, within } from '@testing-library/react';
import type { BrowserBackendList, BrowserCompanionInstallation } from '@open-marketing/contracts';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { BrowserPage } from '../src/pages/browser/index.js';
import { createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { renderWithStudioUi } from './support/render.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

const label = 'Your browser (Example Companion)';
const installUrl = 'https://example.com/browser/install';

async function companionCard({ installation, metadata }: {
  installation: BrowserCompanionInstallation;
  metadata: Pick<BrowserBackendList['items'][number], 'companionName'>;
}) {
  const { runtime } = testRuntime();
  const api: StudioApiPort = { ...createSampleStudioApi({ runtime }),
    browserState: async () => ({ ok: true, value: { settings: { backendPluginId: null, sites: {}, stopped: false }, tabs: [] } }),
    browserBackends: async () => ({ ok: true, value: { items: [{ pluginId: 'example-browser', label, installUrl, installation, ...metadata }] } }),
  };
  renderWithStudioUi(createElement(BrowserPage, { api, runtime }));
  return within(await screen.findByRole('region', { name: label, exact: true }));
}

describe.each([
  { behavior: 'with a short companion name', metadata: { companionName: 'Example Companion' }, name: 'Example Companion' },
  { behavior: 'when the plugin supplies only a backend label', metadata: {}, name: label },
])('$behavior', ({ metadata, name }) => {
  it('names the install link when the companion is missing', async () => {
    const card = await companionCard({ installation: 'missing', metadata });
    expect(card.getByRole('link', { name: `Install ${name}`, exact: true }).getAttribute('href')).toBe(installUrl);
  });

  it('names the installed companion and hides the install link', async () => {
    const card = await companionCard({ installation: 'installed', metadata });
    expect(card.getByText(`${name} is installed.`, { exact: true }).textContent).toBe(`${name} is installed.`);
    expect(card.queryByRole('link')).toBeNull();
  });

  it('names the companion in the unavailable status and still offers the install link', async () => {
    const card = await companionCard({ installation: 'unavailable', metadata });
    const status = `Could not check whether ${name} is installed.`;
    expect(card.getByText(status, { exact: true }).textContent).toBe(status);
    expect(card.getByRole('link', { name: `Install ${name}`, exact: true }).getAttribute('href')).toBe(installUrl);
  });
});
