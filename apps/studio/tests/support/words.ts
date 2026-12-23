import { readFileSync } from 'node:fs';
import { SETTINGS_DIALOG_DICTIONARIES } from '@jini-ai/ui';
import { OM_LOCALES, type Locale } from '@open-marketing/contracts';
import { createStudioWords } from '../../src/app/shell/i18n/studio-words.js';

type Translated = Exclude<Locale, 'en'>;
export const translatedLocales = OM_LOCALES.map(({ code }) => code).filter((code): code is Translated => code !== 'en');

/** The words Studio ships for one language, straight from its file. */
export function shippedWords({ locale }: { locale: Translated }): Record<string, string> {
  return JSON.parse(readFileSync(new URL(`../../src/app/shell/i18n/words/${locale}.json`, import.meta.url), 'utf8')) as Record<string, string>;
}

/** Every language as Studio shows it once loaded: Jini's settings words with Studio's on top. */
export const studioDictionaries: Record<string, Record<string, string>> = Object.fromEntries(translatedLocales.map(locale =>
  [locale, { ...SETTINGS_DIALOG_DICTIONARIES[locale], ...shippedWords({ locale }) }]));

/** The real word holder with files that answer at once, so a test can wait with a plain act(). */
export function readyWords({ request }: { request?: (asked: { locale: Translated }) => void } = {}) {
  const files = Object.fromEntries(translatedLocales.map(locale => [locale, async () => {
    request?.({ locale });
    return { default: shippedWords({ locale }) };
  }])) as unknown as NonNullable<NonNullable<Parameters<typeof createStudioWords>[0]>['files']>;
  return createStudioWords({ files });
}
