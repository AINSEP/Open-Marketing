/** @vitest-environment jsdom */
import { createElement } from 'react';
import ts from 'typescript';
import { interpolate } from '@jini-ai/core/text';
import { I18nProvider } from '@jini-ai/ui';
import { supportedLocales } from '@open-marketing/contracts';
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { leadsI18n } from '../src/pages/leads/index.js';
import { measureI18n } from '../src/pages/measure/index.js';
import { sectionsI18n } from '../src/pages/sections/index.js';
import { TrackingPage, trackingI18n } from '../src/pages/tracking/index.js';
import { BrandProfile } from '../src/widgets/workspace-canvas/ui/BrandProfile.js';
import { observationText, scaledMetricText, workspaceCanvasI18n } from '../src/widgets/workspace-canvas/index.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

const dictionaries: Record<string, Record<string, Record<string, string>>> = {
  leads: leadsI18n, measure: measureI18n, sections: sectionsI18n, tracking: trackingI18n, 'workspace-canvas': workspaceCanvasI18n,
};

const sources = import.meta.glob<string>([
  '../src/pages/{leads,measure,sections,tracking}/**/*.{ts,tsx}',
  '../src/widgets/workspace-canvas/**/*.{ts,tsx}',
  '!**/*-i18n.ts',
], { eager: true, query: '?raw', import: 'default' });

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

it('includes every literal English lookup in the owning dictionary', () => {
  for (const [file, source] of Object.entries(sources)) {
    const feature = file.split('/')[3];
    for (const key of sourceKeys({ file, source })) expect(dictionaries[feature].es, file).toHaveProperty([key]);
  }
});

function placeholders({ text }: { text: string }) {
  return (text.match(/\{\w+\}/g) ?? []).sort();
}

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
