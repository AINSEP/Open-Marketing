import { SETTINGS_DIALOG_DICTIONARIES } from '@jini-ai/ui';
import type { Locale } from '@open-marketing/contracts';

type Words = Record<string, string>;
type WordFiles = Record<Exclude<Locale, 'en'>, () => Promise<{ default: Words }>>;

/** One file per language, fetched only when that language is chosen. English is the key itself. */
const wordFiles: WordFiles = {
  es: () => import('./words/es.json', { with: { type: 'json' } }),
  id: () => import('./words/id.json', { with: { type: 'json' } }),
  de: () => import('./words/de.json', { with: { type: 'json' } }),
  'zh-CN': () => import('./words/zh-CN.json', { with: { type: 'json' } }),
  'zh-TW': () => import('./words/zh-TW.json', { with: { type: 'json' } }),
  'pt-BR': () => import('./words/pt-BR.json', { with: { type: 'json' } }),
  ru: () => import('./words/ru.json', { with: { type: 'json' } }),
  fa: () => import('./words/fa.json', { with: { type: 'json' } }),
  ar: () => import('./words/ar.json', { with: { type: 'json' } }),
  ja: () => import('./words/ja.json', { with: { type: 'json' } }),
  ko: () => import('./words/ko.json', { with: { type: 'json' } }),
  pl: () => import('./words/pl.json', { with: { type: 'json' } }),
  hu: () => import('./words/hu.json', { with: { type: 'json' } }),
  fr: () => import('./words/fr.json', { with: { type: 'json' } }),
  uk: () => import('./words/uk.json', { with: { type: 'json' } }),
  tr: () => import('./words/tr.json', { with: { type: 'json' } }),
  th: () => import('./words/th.json', { with: { type: 'json' } }),
  it: () => import('./words/it.json', { with: { type: 'json' } }),
  hi: () => import('./words/hi.json', { with: { type: 'json' } }),
  ur: () => import('./words/ur.json', { with: { type: 'json' } }),
  bn: () => import('./words/bn.json', { with: { type: 'json' } }),
};

export const studioRtlLocales = ['ar', 'fa', 'ur'] as const;

/**
 * Holds the languages loaded so far. Load a language before showing it: a word it lacks shows in English.
 * @example await words.load({ locale: 'es' }); setLocale('es');
 */
export function createStudioWords({ files = wordFiles }: { files?: WordFiles } = {}) {
  const dictionaries: Partial<Record<Locale, Words>> = { en: SETTINGS_DIALOG_DICTIONARIES.en };
  return {
    dictionaries,
    async load({ locale }: { locale: Locale }): Promise<void> {
      if (locale === 'en' || dictionaries[locale]) return;
      const file = await files[locale]();
      dictionaries[locale] = { ...SETTINGS_DIALOG_DICTIONARIES[locale], ...file.default };
    },
  };
}

export type StudioWords = ReturnType<typeof createStudioWords>;
