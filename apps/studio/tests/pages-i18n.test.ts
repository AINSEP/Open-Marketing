/** @vitest-environment jsdom */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import ts from 'typescript';
import { interpolate } from '@jini-ai/core/text';
import { I18nProvider } from '@jini-ai/ui';
import { supportedLocales } from '@open-marketing/contracts';
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { leadsI18n } from '../src/pages/leads/index.js';
import { browserI18n } from '../src/pages/browser/index.js';
import { calendarI18n } from '../src/pages/calendar/index.js';
import { officeI18n } from '../src/pages/office/index.js';
import { measureI18n } from '../src/pages/measure/index.js';
import { sectionsI18n } from '../src/pages/sections/index.js';
import { TrackingPage, trackingI18n } from '../src/pages/tracking/index.js';
import { MarketplacePage, marketplaceI18n } from '../src/pages/marketplace/index.js';
import { plannedI18n } from '../src/pages/planned/index.js';
import { BrandProfile } from '../src/widgets/workspace-canvas/ui/BrandProfile.js';
import { observationText, overviewI18n, scaledMetricText, workspaceCanvasI18n } from '../src/widgets/workspace-canvas/index.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';
import { studioDictionaries } from '../src/app/shell/i18n/studio-dictionaries.js';

afterEach(cleanup);

it('renders a localized Marketplace status and keeps the plugin description accessible', () => {
  render(createElement(I18nProvider, { initialLocale: 'es', dictionaries: marketplaceI18n,
    children: createElement(MarketplacePage, { target: '/marketplace/plugins' }) }));
  const status = screen.getByRole('note');
  expect(status.textContent).toBe('Pronto Esta parte del mercado aún no está abierta.');
  expect(screen.getByText('Plugins que añaden páginas, gráficos y conexiones a Open Marketing.').closest('[inert]')).toBeNull();
});

const dictionaries: Record<string, Record<string, Record<string, string>>> = {
  browser: browserI18n, calendar: calendarI18n, leads: leadsI18n, measure: measureI18n, office: officeI18n, planned: plannedI18n, sections: sectionsI18n, tracking: trackingI18n, 'workspace-canvas': workspaceCanvasI18n,
};

const sourceFolders = {
  browser: 'pages/browser',
  calendar: 'pages/calendar',
  leads: 'pages/leads',
  measure: 'pages/measure',
  office: 'pages/office',
  planned: 'pages/planned',
  sections: 'pages/sections',
  tracking: 'pages/tracking',
  'workspace-canvas': 'widgets/workspace-canvas',
};

function readSources({ folder }: { folder: string }) {
  const directory = resolve(dirname(fileURLToPath(import.meta.url)), '../src', folder);
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.tsx?$/.test(file) && !file.endsWith('-i18n.ts'))
    .map(file => ({ file, source: readFileSync(resolve(directory, file), 'utf8') }));
}

function translationArguments({ node }: { node: ts.Node }): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (!ts.isConditionalExpression(node)) return [];
  return [...translationArguments({ node: node.whenTrue }), ...translationArguments({ node: node.whenFalse })];
}

function sourceKeys({ file, source }: { file: string; source: string }): string[] {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const keys: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && /(?:^|\.)t$/.test(node.expression.getText(ast)) && node.arguments[0]) {
      keys.push(...translationArguments({ node: node.arguments[0] }));
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return keys;
}

// These controls reuse the shell's existing OAuth, approval and generic UI messages.
const sharedMediaMessages = new Set([
  'Agent Plugins', 'Client configuration required', 'Close', 'Connect {name}',
  'Continue to {name}', 'Expires: {date}', 'Loading…',
]);

it('includes every literal English lookup in its feature or shared dictionary', () => {
  for (const [feature, folder] of Object.entries(sourceFolders)) {
    const keys = readSources({ folder }).flatMap(sourceKeys);
    for (const key of keys) {
      // Dashboard copy ships in its own English-fallback dictionary (overview-i18n.ts).
      if (feature === 'workspace-canvas' && (sharedMediaMessages.has(key) || Object.hasOwn(overviewI18n.es ?? {}, key))) continue;
      expect(dictionaries[feature].es, folder).toHaveProperty([key]);
    }
  }
});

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

function validateLocale({ locale, english, entries }: {
  locale: string; english: readonly string[]; entries: Record<string, string>;
}) {
  expect(Object.keys(entries), locale).toEqual(english);
  for (const key of english) {
    expect(entries[key].trim(), key).not.toBe('');
    expect(placeholders({ text: entries[key] }), key).toEqual(placeholders({ text: key }));
  }
}

for (const [feature, dictionary] of Object.entries(dictionaries)) {
  it(`${feature} has the same English source keys and placeholders in every locale`, () => {
    const locales = supportedLocales.slice(1);
    expect(Object.keys(dictionary)).toEqual(locales);
    const english = [...new Set(Object.values(dictionary).flatMap(Object.keys))].sort();
    for (const locale of locales) validateLocale({ locale, english, entries: dictionary[locale] });
  });
}

it('renders a Spanish tracking form and preserves the routing paths as code', () => {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  const page = createElement(TrackingPage, { api, runtime });
  render(createElement(I18nProvider, { initialLocale: 'es', dictionaries: trackingI18n, children: page }));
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
  view.rerender(createElement(I18nProvider, { initialLocale: 'en', dictionaries: trackingI18n, children: page }));
  expect(screen.getByLabelText('Destination URL')).toBeDefined();
  cleanup();
  render(createElement(BrandProfile, { api, runtime, sample: true, onOpenChat() {} }));
  expect(screen.getByText('Connect to your workspace server to edit the brand profile')).toBeDefined();
});

it('uses locale-specific date and decimal display without losing micros', () => {
  const { de } = dictionaries['workspace-canvas'];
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
  render(createElement(I18nProvider, { initialLocale: 'ja', dictionaries: workspaceCanvasI18n, children: page }));
  expect(screen.getByRole('region', { name: 'ブランドプロフィール' })).toBeDefined();
  expect(screen.getByText('ブランドプロフィールを編集するにはワークスペースのサーバーに接続してください')).toBeDefined();
});
