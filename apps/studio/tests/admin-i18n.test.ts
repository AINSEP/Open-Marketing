// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import ts from 'typescript';
import { createDictionaryTranslator } from '@jini-ai/core/text';
import { I18nProvider, useI18n } from '@jini-ai/ui';
import type { TranslationDict } from '@jini-ai/ui';
import { supportedLocales } from '@open-marketing/contracts';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithStudioUi as render } from './support/render.js';
import { createElement, Fragment } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { StudioErrorBoundary } from '../src/app/shell/StudioErrorBoundary.js';
import { browserRoutes } from '../src/composition/adapters/browser.js';
import { createNavigationController } from '../src/features/navigate/index.js';
import { settingsDictionaries } from '../src/app/shell/settings-i18n.js';
import { shellDictionaries } from '../src/app/shell/shell-i18n.js';
import { AgentPluginsPage, SkillsPage, conversionGrantDictionaries, integrationDictionaries, messagingDictionaries, packageDictionaries } from '../src/pages/addons/index.js';
import { marketplaceI18n } from '../src/pages/marketplace/index.js';
import { browserI18n } from '../src/pages/browser/index.js';
import { officeI18n } from '../src/pages/office/index.js';
import { plannedI18n } from '../src/pages/planned/index.js';
import { playgroundI18n } from '../src/pages/playground/index.js';
import { aiAgentsI18n } from '../src/pages/ai-agents/index.js';
import { observabilityI18n } from '../src/pages/observability/index.js';
import { ROUTES, NAV_GROUPS } from '../src/shared/navigation/index.js';
import { sharedUiDictionaries } from '../src/shared/ui/index.js';
import { ACCENTS, THEMES } from '../src/themes/registry.js';
import { testStudio } from './support/studio.js';

// Stub the assistant renderer while preserving the real locale dictionaries.
vi.mock(import('../src/widgets/om-chat/index.js'), async importOriginal => ({
  ...await importOriginal(),
  OMChatPane: () => createElement(Fragment),
}));

const sections = {
  shell: shellDictionaries,
  settings: settingsDictionaries,
  'shared UI': sharedUiDictionaries,
  packages: packageDictionaries,
  integrations: integrationDictionaries,
  'conversion grants': conversionGrantDictionaries,
  messaging: messagingDictionaries,
};
const nonEnglish = supportedLocales.slice(1).filter(locale => locale !== 'en');
const dictionaries = Object.fromEntries(nonEnglish.map(locale => [
  locale,
  mergeCopy({ dictionaries: Object.values(sections).map(section => section[locale]) }),
]));

function mergeCopy({ dictionaries }: { dictionaries: readonly Readonly<TranslationDict>[] }): TranslationDict {
  const merged: TranslationDict = {};
  for (const dictionary of dictionaries) {
    for (const [key, value] of Object.entries(dictionary)) {
      if (Object.hasOwn(merged, key)) expect(merged[key], key).toBe(value);
      merged[key] = value;
    }
  }
  return merged;
}

function placeholders({ text }: { text: string }) {
  return (text.match(/\{\w+\}/g) ?? []).sort();
}

describe.each(Object.entries(sections).map(([name, copy]) => ({ name, copy })))('$name dictionary', ({ name, copy }) => {
  const keys = Object.keys(copy.es).sort();
  const translate = createDictionaryTranslator({ featureDictionary: copy });

  it('has the supported non-English locales in order and retains English source keys', () => {
    expect(Object.keys(copy)).toEqual(name === 'packages' ? ['en', ...nonEnglish] : nonEnglish);
    if (name === 'packages') expect(packageDictionaries.en).toEqual(Object.fromEntries(keys.map(key => [key, key])));
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.map(key => translate({ locale: 'en', key }))).toEqual(keys);
  });

  it.each(nonEnglish)('covers every key and preserves placeholders in %s', locale => {
    const dictionary: Readonly<TranslationDict> = copy[locale];
    expect(Object.keys(dictionary).sort()).toEqual(keys);
    for (const key of keys) {
      expect(dictionary[key].trim(), key).toBeTruthy();
      expect(placeholders({ text: dictionary[key] }), key).toEqual(placeholders({ text: key }));
    }
  });
});

it('keeps the new add-on failure keys in the same order and in English in every locale', () => {
  const expected = [
    'Add-on files could not be read.',
    'Add-on tools could not load.',
    'The add-on did not answer.',
  ];
  for (const locale of supportedLocales) {
    const copy = packageDictionaries[locale];
    expect(Object.keys(copy).filter(key => expected.includes(key))).toEqual(expected);
    expect(expected.map(key => copy[key as keyof typeof copy])).toEqual(expected);
  }
});

const literalCopySources = [
  'app/shell/AppearancePicker.tsx',
  'app/shell/Events.tsx',
  'app/shell/StudioErrorBoundary.tsx',
  'pages/addons/model/integrations.hooks.ts',
  'pages/addons/model/packages.hooks.ts',
  'pages/addons/ui/ConversionGrants.tsx',
  'pages/addons/ui/IntegrationsPage.tsx',
  'pages/addons/ui/MessageComposer.tsx',
  'pages/addons/ui/PackagePages.tsx',
  'shared/ui/PageTabs.tsx',
];

function literalTranslationKeys({ file }: { file: string }): string[] {
  const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const keys: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't') {
      const key = node.arguments[0];
      if (key && ts.isStringLiteralLike(key)) keys.push(key.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return keys;
}

it('covers English source keys from the owned translation call sites', () => {
  for (const file of literalCopySources) {
    for (const key of literalTranslationKeys({ file })) {
      expect(Object.hasOwn(dictionaries.es, key), file + ' · ' + key).toBe(true);
    }
  }
});

it('covers the English source labels provided by the route and appearance registries', () => {
  const shellCopy: Readonly<TranslationDict> = { ...shellDictionaries.es, ...marketplaceI18n.es, ...browserI18n.es, ...officeI18n.es, ...plannedI18n.es, ...playgroundI18n.es, ...aiAgentsI18n.es, ...observabilityI18n.es };
  const settingsCopy: Readonly<TranslationDict> = settingsDictionaries.es;
  const routeKeys = Object.values(ROUTES).flatMap(route => [route.label, route.description]).filter(Boolean);
  expect([...routeKeys, ...NAV_GROUPS.map(group => group.label)].every(key => Object.hasOwn(shellCopy, key))).toBe(true);
  const appearanceKeys = [...THEMES.filter(theme => theme.id !== 'om-ink'), ...Object.values(ACCENTS)].map(choice => choice.label);
  expect(appearanceKeys.every(key => Object.hasOwn(settingsCopy, key))).toBe(true);
});

function localized({ locale, children }: { locale: string; children: ReactNode }) {
  return createElement(I18nProvider, { dictionaries, initialLocale: locale, syncDocumentAttributes: false, children });
}

function LocaleSwitch() {
  const { setLocale } = useI18n();
  return createElement('button', { onClick: () => setLocale('fr') }, 'Switch locale');
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

it('switches the shell, page heading, settings tabs and appearance names in place', { timeout: 15_000 }, async () => {
  const studio = testStudio();
  const navigation = createNavigationController({ browser: browserRoutes({ host: window }), timers: studio.timer.runtime.timers, timeoutMs: 5000 });
  navigation.select({ target: 'settings' });
  render(localized({ locale: 'en', children: createElement(Fragment, null,
    createElement(LocaleSwitch), createElement(Shell, { ...studio.props, navigation })) }));
  expect(screen.getByRole('heading', { name: 'Settings', level: 1 })).toBeTruthy();
  expect(await screen.findByRole('tab', { name: 'Allowance' })).toBeTruthy();
  expect(screen.getByRole('tablist', { name: 'Page sections' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Switch locale' }));
  expect(screen.getByRole('heading', { name: 'Paramètres', level: 1 })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Plafond de dépenses' })).toBeTruthy();
  expect(screen.getByRole('tablist', { name: 'Sections de la page' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Extensions d’agent' })).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Plafond de dépenses' }));
  expect(await screen.findByRole('heading', { name: 'Plafond de génération d’images' })).toBeTruthy();

  fireEvent.click(screen.getByRole('tab', { name: 'Développeur' }));
  expect(await screen.findByText('Aucun événement local pour le moment')).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: 'Apparence' }));
  expect(await screen.findByRole('heading', { name: 'Apparence', level: 1 })).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'Moderne' })).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'OM Ink' })).toBeTruthy();
  navigation.dispose();
  studio.dispose();
});

it('keeps local access in its own Settings tab', { timeout: 15_000 }, async () => {
  const studio = testStudio();
  const navigation = createNavigationController({ browser: browserRoutes({ host: window }), timers: studio.timer.runtime.timers, timeoutMs: 5000 });
  navigation.select({ target: 'settings' });
  const localAccess: NonNullable<typeof studio.props.api.localAccess> = {
    read: async () => ({ ok: true, value: { localAccess: 'open' } }),
    lock: async () => ({ ok: true, value: { localAccess: 'locked', mcpToken: 'fixture' } }),
    requestOpen: async () => ({ ok: true, value: { localAccess: 'open' } }),
  };
  render(localized({ locale: 'en', children: createElement(Shell, { ...studio.props, api: { ...studio.props.api, localAccess }, navigation }) }));
  expect(await screen.findByRole('tab', { name: 'Local access', selected: true })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Local access' })).toBeTruthy();
  expect(screen.getByText('Open: apps on this computer can use Open Marketing')).toBeTruthy();
  expect(screen.getByText('Locked: only this window and tools you give the token to')).toBeTruthy();
  fireEvent.click(await screen.findByRole('tab', { name: 'Developer' }));
  expect(screen.queryByRole('heading', { name: 'Local access' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Local access' }));
  expect(screen.getByRole('heading', { name: 'Local access' })).toBeTruthy();
  navigation.dispose();
  studio.dispose();
});

it('keeps the English labels in add-ons when rendered without a provider', async () => {
  const studio = testStudio();
  render(createElement(SkillsPage, studio.props));
  expect(screen.getByRole('tab', { name: 'Installed' })).toBeTruthy();
  expect(await screen.findByRole('heading', { name: 'No skills installed' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Add a skill' })).toBeTruthy();
  expect(screen.queryByRole('searchbox', { name: 'Search add-ons' })).toBeNull();
  studio.dispose();
});

it('renders French credential actions and preserves fields and descriptions from the plugin', async () => {
  const studio = testStudio();
  const manifestDescription = 'Original manifest description from the plugin.';
  const result = await studio.props.api.addons!.list({ query: { kind: 'agent-plugin', limit: 100 } });
  if (!result.ok) throw new Error('Fixture plugin list not available');
  const plugin = result.value.items.find(item => item.id === 'sample-key-service');
  if (!plugin) throw new Error('Fixture key plugin not available');
  const api = { ...studio.props.api, addons: { ...studio.props.api.addons!, list: async () => ({
    ok: true as const, value: { ...result.value, items: [{ ...plugin, description: manifestDescription }] },
  }) } };
  render(localized({ locale: 'fr', children: createElement(AgentPluginsPage, { ...studio.props, api }) }));
  expect(screen.getByRole('tab', { name: 'Installés' })).toBeTruthy();
  expect(await screen.findByText(manifestDescription)).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Connecter ' + plugin.name }));
  expect(await screen.findByRole('button', { name: 'Enregistrer le jeton' })).toBeTruthy();
  studio.dispose();
});

function Crash(): never {
  throw new Error('Fixture crash');
}

it.each([
  { locale: 'en', message: 'Studio could not display this screen. Reload to reopen the workspace.' },
  { locale: 'fr', message: 'Studio n’a pas pu afficher cet écran. Rechargez la page pour rouvrir l’espace de travail.' },
])('renders the safe error boundary in $locale', async ({ locale, message }) => {
  const track = vi.fn();
  const onCaughtError = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  // React exposes the caught-error callback directly, but the pinned Testing Library types do not.
  const root = createRoot(container, { onCaughtError });
  try {
    await act(async () => {
      const boundary = createElement(StudioErrorBoundary, { track, screen: () => 'settings' as const }, createElement(Crash));
      root.render(localized({ locale, children: boundary }));
    });
    expect(onCaughtError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Fixture crash' }), expect.anything());
    expect(screen.getByRole('alert').textContent).toBe(message);
    // The error name and code position are recorded; the message text never is.
    expect(track).toHaveBeenCalledWith({ name: 'studio.render_crash' }, { properties: { screen: 'settings', errorCode: 'render_crash',
      errorName: 'Error', location: expect.stringMatching(/^admin-i18n\.test\.ts:\d+:\d+$/) } });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
