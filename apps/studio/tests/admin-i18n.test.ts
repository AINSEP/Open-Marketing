// @vitest-environment jsdom
import { I18nProvider, useI18n } from '@jini-ai/ui';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithStudioUi as render } from './support/render.js';
import { createElement, Fragment } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { StudioErrorBoundary } from '../src/app/shell/StudioErrorBoundary.js';
import { browserRoutes } from '../src/composition/adapters/browser.js';
import { createNavigationController } from '../src/features/navigate/index.js';
import { AgentPluginsPage, SkillsPage } from '../src/pages/addons/index.js';
import { ROUTES, NAV_GROUPS } from '../src/shared/navigation/index.js';
import { ACCENTS, THEMES } from '../src/themes/registry.js';
import { testStudio } from './support/studio.js';
import { studioDictionaries } from './support/words.js';

// Stub the assistant renderer.
vi.mock(import('../src/widgets/om-chat/index.js'), async importOriginal => ({
  ...await importOriginal(),
  OMChatPane: () => createElement(Fragment),
}));

/** Shown in English in every language until the next batch of translations. A word file never holds English placeholders. */
const awaitingTranslation = [
  'Control what the assistant does in a web browser, or stop it.',
  'Summaries of your results that you can share.',
  'Turn raw video into a clean cut, without the pauses and mistakes.',
  'VidCut',
  'Your pictures, videos and files.',
];

it('covers the English source labels provided by the route and appearance registries', () => {
  const words = studioDictionaries.es!;
  const routeKeys = Object.values(ROUTES).flatMap(route => [route.label, route.description]).filter(Boolean);
  const missing = [...routeKeys, ...NAV_GROUPS.map(group => group.label)].filter(key => !Object.hasOwn(words, key));
  expect(missing.sort()).toEqual([...awaitingTranslation].sort());
  const appearanceKeys = [...THEMES, ...Object.values(ACCENTS)].map(choice => choice.label);
  expect(appearanceKeys.every(key => Object.hasOwn(words, key))).toBe(true);
});

function localized({ locale, children }: { locale: string; children: ReactNode }) {
  return createElement(I18nProvider, { dictionaries: studioDictionaries, initialLocale: locale, syncDocumentAttributes: false, children });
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
  expect(screen.getByRole('radio', { name: 'Verre' })).toBeTruthy();
  expect(screen.queryByRole('radio', { name: 'OM Ink' })).toBeNull();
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
    // The event keeps the active screen and the masked diagnostic message.
    expect(track).toHaveBeenCalledWith({ name: 'studio.render_crash' }, { properties: { screen: 'settings', errorCode: 'render_crash',
      errorName: 'Error', errorMessage: 'Fixture crash', location: expect.stringMatching(/^admin-i18n\.test\.ts:\d+:\d+$/) } });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
