/** @vitest-environment jsdom */
import { execFileSync } from 'node:child_process';
import { URL as FileURL, fileURLToPath } from 'node:url';
import { I18nProvider } from '@jini-ai/ui';
import { OM_LOCALES, type Locale } from '@open-marketing/contracts';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { browserRoutes } from '../src/composition/adapters/browser.js';
import { createStudioApp } from '../src/composition/index.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import { ChatApproval } from '../src/widgets/om-chat/ChatApproval.js';
import { testRuntime } from './support/runtime.js';
import { createStudioWords } from '../src/app/shell/i18n/studio-words.js';
import { readyWords, studioDictionaries, translatedLocales } from './support/words.js';
import { isValidElementHandle } from '@jini-ai/core/agent-handles';
import { screenDriver } from './support/page-driver.js';
import { openChatSettings } from './support/render.js';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  window.sessionStorage.clear();
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
});

it('checks every shipped language file against the English source', () => {
  const script = fileURLToPath(new FileURL('../../../development/scripts/i18n-check.mjs', import.meta.url));
  expect(execFileSync(process.execPath, [script], { encoding: 'utf8', timeout: 30_000 })).toMatch(/i18n parity PASS/);
}, 35_000);

function mountWorkspace({ locale, words = readyWords() }: { locale: Locale; words?: ReturnType<typeof readyWords> }) {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  const write = vi.fn(api.setWorkspaceLanguage!);
  const root = document.createElement('div');
  document.body.append(root);
  window.location.hash = '#settings?tab=language';
  const app = createStudioApp({ root: createRoot(root), api: { ...api, setWorkspaceLanguage: write }, words, runtime, browser: browserRoutes({ host: window }), doc: document });
  return {
    api, write, root, runtime,
    async start() {
      await api.setWorkspaceLanguage!({ locale });
      await act(async () => app.start());
    },
    async stop() {
      await act(async () => app.stop());
      root.remove();
    },
  };
}

it.each([
  { locale: 'en', assistant: /open assistant/i, language: 'Language', chat: 'Chat settings', display: 'Display' },
  { locale: 'es', assistant: /abrir .*asistente/i, language: 'Idioma', chat: 'Ajustes del chat', display: 'Visualización' },
] as const)('uses saved $locale for Language settings and chat settings on the first mount', async ({ locale, assistant, language, chat, display }) => {
  const studio = mountWorkspace({ locale });
  try {
    await studio.start();
    const group = within(screen.getByRole('radiogroup', { name: language }));
    expect(group.getAllByRole('radio')).toHaveLength(22);
    expect(group.getAllByRole('radio').map(radio => radio.querySelector('.jini-settings-language-tile-code')?.textContent))
      .toEqual(OM_LOCALES.map(option => option.code));
    const handles = group.getAllByRole('radio').map(radio => radio.getAttribute('data-agent-element') ?? '');
    expect(handles).toEqual(OM_LOCALES.map(option => 'settings-language-option-' + option.code.toLowerCase()));
    expect(new Set(handles).size).toBe(handles.length); expect(handles.every(handle => isValidElementHandle({ handle }))).toBe(true);
    const { driver } = screenDriver(studio);
    await expect(driver.click({ handle: 'settings-language-option-zh-cn' })).rejects.toThrow('This control cannot be clicked by the assistant. Use the tool catalog for business actions.');
    expect(group.getByRole('radio', { name: new RegExp(locale + '$') }).getAttribute('aria-checked')).toBe('true');
    expect(document.documentElement.lang).toBe(locale);
    expect(document.documentElement.dir).toBe('ltr');
    fireEvent.click(screen.getByRole('button', { name: assistant }));
    openChatSettings({ label: chat });
    expect(screen.getByRole('heading', { name: chat })).toBeDefined();
    expect(screen.getByRole('tab', { name: display })).toBeDefined();
    expect(studio.write).not.toHaveBeenCalled();
  } finally { await studio.stop(); }
}, 30_000);

it('reloads the saved language after a frontend notification and keeps it on a failed read', async () => {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  const read = vi.fn(api.workspaceLanguage!);
  const source = new EventTarget();
  const root = document.createElement('div');
  document.body.append(root);
  window.location.hash = '#settings?tab=language';
  const words = readyWords();
  const load = vi.fn(words.load);
  const app = createStudioApp({
    root: createRoot(root), api: { ...api, workspaceLanguage: read }, words: { ...words, load },
    runtime, browser: browserRoutes({ host: window }), doc: document,
    frontend: { root, reducedMotion: () => true, scroll: vi.fn(), transport: {
      baseUrl: '', openStream: () => ({ addEventListener: source.addEventListener.bind(source) as EventSource['addEventListener'], close() {} }),
    } },
  });
  const send = (frame: Record<string, unknown>) => source.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }));
  const refresh = () => send({ type: 'projection-changed', frontendSessionId: 'studio', projection: 'language' });
  try {
    await act(async () => {
      app.start();
      send({ type: 'attached', sessionId: 'studio', bindToken: 'fixture' });
    });
    expect(document.documentElement.lang).toBe('en');
    expect(read).toHaveBeenCalledTimes(1);

    await api.setWorkspaceLanguage!({ locale: 'ar' });
    const pending = Promise.withResolvers<void>();
    load.mockImplementationOnce(async choice => { await pending.promise; await words.load(choice); });
    await act(async () => { refresh(); });
    expect(load).toHaveBeenLastCalledWith({ locale: 'ar' });
    expect(document.documentElement.lang).toBe('en');
    await act(async () => { pending.resolve(); });
    expect(document.documentElement.lang).toBe('ar');

    await api.setWorkspaceLanguage!({ locale: 'en' });
    read.mockResolvedValueOnce({ ok: false, error: { code: 'unavailable', message: 'Fixture read failed', retryable: true } });
    await act(async () => { refresh(); });
    expect(document.documentElement.lang).toBe('ar');
    expect(screen.getByRole('alert')).toBeDefined();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: studioDictionaries.ar['Try again'] })); });
    expect(document.documentElement.lang).toBe('en');
    expect(screen.queryByRole('alert')).toBeNull();
  } finally {
    await act(async () => app.stop());
    root.remove();
  }
});

it('waits for the workspace language before painting and aborts it when Studio stops', async () => {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  let signal: AbortSignal | undefined;
  const deferred = Promise.withResolvers<Awaited<ReturnType<NonNullable<typeof api.workspaceLanguage>>>>();
  api.workspaceLanguage = input => { signal = input.signal; return deferred.promise; };
  const root = { render: vi.fn(), unmount: vi.fn() };
  const app = createStudioApp({ root, api, words: readyWords(), runtime, browser: null });
  app.start();
  expect(root.render).not.toHaveBeenCalled();
  app.stop();
  expect(signal?.aborted).toBe(true);
  deferred.resolve({ ok: true, value: { locale: 'ar' } });
  await deferred.promise;
  expect(root.render).not.toHaveBeenCalled();
});

it('shows the French sidebar Settings link at its final position once workspace navigation is loaded', async () => {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  await api.setWorkspaceLanguage!({ locale: 'fr' });
  const original = await api.snapshot({});
  if (!original.ok) throw new Error('Expected a workspace snapshot');
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.snapshot>>>();
  const root = document.createElement('div');
  document.body.append(root);
  const app = createStudioApp({ root: createRoot(root), api: { ...api, snapshot: () => pending.promise }, words: readyWords(), runtime, browser: browserRoutes({ host: window }), doc: document });
  try {
    await act(async () => app.start());
    expect(screen.getByRole('link', { name: /^Médias$/ })).toBeDefined();
    expect(screen.queryByRole('link', { name: /^Paramètres$/ })).toBeNull();
    expect(document.querySelector('[data-agent-element="topbar-settings"]')).not.toBeNull();
    await act(async () => pending.resolve({ ok: true, value: { ...original.value, contributions: [{ kind: 'admin', id: '/addons/plugins' }] } }));
    const settings = screen.getByRole('link', { name: /^Paramètres$/ });
    expect(document.querySelector('#studio-sidebar a[href="#/addons/plugins"]')).not.toBeNull();
    fireEvent.click(settings);
    expect(await screen.findByRole('tab', { name: /^Langue$/ })).toBeDefined();
  } finally { await act(async () => app.stop()); root.remove(); }
});

it('updates the live provider and document direction only after the workspace save succeeds', async () => {
  const studio = mountWorkspace({ locale: 'en' });
  try {
    await studio.start();
    studio.write.mockResolvedValueOnce({ ok: false, error: { code: 'unavailable', message: 'Fixture failure', retryable: true } });
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /العربية/ })); });
    expect(screen.getByRole('alert').textContent).toContain('Workspace language unavailable.');
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');

    for (const locale of ['ar', 'fa', 'ur', 'en'] as const) {
      const label = OM_LOCALES.find(option => option.code === locale)!.label;
      await act(async () => { fireEvent.click(screen.getByRole('radio', { name: new RegExp(label) })); });
      expect(document.documentElement.lang).toBe(locale);
      expect(document.documentElement.dir).toBe(locale === 'en' ? 'ltr' : 'rtl');
      expect(await studio.api.workspaceLanguage!({})).toEqual({ ok: true, value: { locale } });
    }
    expect(screen.queryByRole('alert')).toBeNull();
  } finally { await studio.stop(); }
}, 30_000);

it('loads no words for English, and only the chosen language after a switch', async () => {
  const asked: string[] = [];
  const studio = mountWorkspace({ locale: 'en', words: readyWords({ request: ({ locale }) => { asked.push(locale); } }) });
  try {
    await studio.start();
    expect(asked).toEqual([]);
    for (const name of [/español/, /English/, /español/]) await act(async () => { fireEvent.click(screen.getByRole('radio', { name })); });
    expect(screen.getByRole('radiogroup', { name: 'Idioma' })).toBeDefined();
    expect(asked).toEqual(['es']);
  } finally { await studio.stop(); }
}, 30_000);

it('keeps the current language when its words cannot be fetched, and shows it after a retry', async () => {
  let fetches = 0;
  const words = readyWords({ request: () => { fetches += 1; if (fetches === 1) throw new Error('Fixture offline'); } });
  const studio = mountWorkspace({ locale: 'en', words });
  try {
    await studio.start();
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /español/ })); });
    expect(screen.getByRole('alert').textContent).toContain('Workspace language unavailable.');
    expect(document.documentElement.lang).toBe('en');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    expect(document.documentElement.lang).toBe('es');
    expect(screen.queryByRole('alert')).toBeNull();
  } finally { await studio.stop(); }
}, 30_000);

it('opens in English with a retry when the saved language cannot be fetched at start-up', async () => {
  let fetches = 0;
  const words = readyWords({ request: () => { fetches += 1; if (fetches === 1) throw new Error('Fixture offline'); } });
  const studio = mountWorkspace({ locale: 'es', words });
  try {
    await studio.start();
    expect(document.documentElement.lang).toBe('en');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    expect(document.documentElement.lang).toBe('es');
  } finally { await studio.stop(); }
}, 30_000);

it('ships a word file for every language Studio offers', async () => {
  const words = createStudioWords();
  for (const locale of translatedLocales) await words.load({ locale });
  expect(words.dictionaries).toMatchObject(studioDictionaries);
});

it.each([
  { locale: 'en', title: 'Approve this action?', allow: 'Allow once', count: 'Count: 2' },
  { locale: 'es', title: '¿Aprobar esta acción?', allow: 'Permitir una vez', count: 'Cantidad: 2' },
] as const)('renders $locale approval prompts with the original reviewed arguments', async ({ locale, title, allow, count }) => {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  const snapshot = await api.snapshot({});
  if (!snapshot.ok) throw new Error('Expected sample approval cards');
  const card = { ...snapshot.value.cards[0]!, classification: 'write' as const, arguments: { tool: 'vendor_fixture_write', input: { count: 2 } } };
  render(createElement(I18nProvider, { initialLocale: locale, dictionaries: studioDictionaries, syncDocumentAttributes: false, children:
    createElement(ChatApproval, { card, api, runtime, sample: true }) }));
  expect(document.querySelector('.approval-card[data-agent-element]')).toBeNull();
  expect(screen.getByRole('heading', { name: title })).toBeDefined();
  expect(screen.getByRole('button', { name: allow })).toBeDefined();
  expect(screen.getByText(count)).toBeDefined();
  const args = document.querySelector('details pre');
  expect(args?.textContent).toContain('"count": 2');
  expect(args?.closest('details')?.open).toBe(false);
});
