/** @vitest-environment jsdom */
import { createElement } from 'react';
import { interpolate } from '@jini-ai/core/text';
import { I18nProvider } from '@jini-ai/ui';
import { supportedLocales } from '@open-marketing/contracts';
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { TrackingPage } from '../src/pages/tracking/index.js';
import { MarketplacePage } from '../src/pages/marketplace/index.js';
import { BrandProfile } from '../src/widgets/workspace-canvas/ui/BrandProfile.js';
import { observationText, scaledMetricText } from '../src/widgets/workspace-canvas/index.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';
import { studioDictionaries } from './support/words.js';

afterEach(cleanup);

it('renders a localized Marketplace status and keeps the plugin description accessible', () => {
  render(createElement(I18nProvider, { initialLocale: 'es', dictionaries: studioDictionaries,
    children: createElement(MarketplacePage, { target: '/marketplace/plugins' }) }));
  const status = screen.getByRole('note');
  expect(status.textContent).toBe('Pronto Esta parte del mercado aún no está abierta.');
  expect(screen.getByText('Plugins que añaden páginas, gráficos y conexiones a Open Marketing.').closest('[inert]')).toBeNull();
});

// These controls reuse the shell's existing OAuth, approval and generic UI messages.
const sharedMediaMessages = new Set([
  'Agent Plugins', 'Client configuration required', 'Close', 'Connect {name}',
  'Continue to {name}', 'Expires: {date}', 'Loading…',
]);

function placeholders({ text }: { text: string }) {
  return (text.match(/\{\w+\}/g) ?? []).sort();
}

it('provides the shared Media controls in every locale', () => {
  for (const locale of supportedLocales.slice(1)) {
    for (const key of sharedMediaMessages) {
      const text = studioDictionaries[locale]?.[key] ?? '';
      expect(text.trim(), locale + ' / ' + key).not.toBe('');
      expect(placeholders({ text }), key).toEqual(placeholders({ text: key }));
    }
  }
});

it('renders a Spanish tracking form and preserves the routing paths as code', () => {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  const page = createElement(TrackingPage, { api, runtime });
  render(createElement(I18nProvider, { initialLocale: 'es', dictionaries: studioDictionaries, children: page }));
  expect(screen.getByRole('region', { name: 'Configuración del seguimiento' })).toBeDefined();
  expect(screen.getByLabelText('URL de destino')).toBeDefined();
  expect(screen.getByText('/web-events.js').tagName).toBe('CODE');
});

it('keeps the English tracking and brand copy with or without a provider', () => {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  const page = createElement(TrackingPage, { api, runtime });
  const view = render(page);
  expect(screen.getByRole('button', { name: 'Generate setup' })).toBeDefined();
  view.rerender(createElement(I18nProvider, { initialLocale: 'en', dictionaries: studioDictionaries, children: page }));
  expect(screen.getByLabelText('Destination URL')).toBeDefined();
  cleanup();
  render(createElement(BrandProfile, { api, runtime, sample: true, onOpenChat() {} }));
  expect(screen.getByText('Connect to your workspace server to edit the brand profile')).toBeDefined();
});

it('uses locale-specific date and decimal display without losing micros', () => {
  const { de = {} } = studioDictionaries;
  const translate = ({ key }: { key: string }) => de[key] ?? key;
  expect(scaledMetricText({ value: '9007199254740993', locale: 'de', t: key => translate({ key }) })).toBe('9.007.199.254,740993');
  const item = { day: '2026-10-19', freshness: 'fresh' as const, retrievedAt: 1, dataThrough: 0, restated: false };
  const observation = observationText({ item, locale: 'de', t: (key, vars) => interpolate({ template: translate({ key }), vars: vars ?? {} }) });
  expect(observation).toContain('19.10.26');
});

it('renders a translated canvas widget', () => {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  const page = createElement(BrandProfile, { api, runtime, sample: true, onOpenChat() {} });
  render(createElement(I18nProvider, { initialLocale: 'ja', dictionaries: studioDictionaries, children: page }));
  expect(screen.getByRole('region', { name: 'ブランドプロフィール' })).toBeDefined();
  expect(screen.getByText('ブランドプロフィールを編集するにはワークスペースのサーバーに接続してください')).toBeDefined();
});
