import { I18nProvider } from '@jini-ai/ui';
import type { Locale } from '@open-marketing/contracts';
import { Shell } from '../Shell.js';
import type { ShellProps } from '../Shell.hooks.js';
import { useWorkspaceLanguage } from './workspace-language.hooks.js';
import { studioRtlLocales, type StudioWords } from './studio-words.js';

export type StudioI18nProps = ShellProps & { initialLocale: Locale; languageUnavailable: boolean; words: StudioWords };

/** The provider is the only runtime writer of the document language and direction. */
export function StudioI18n(props: StudioI18nProps) {
  return <I18nProvider initialLocale={props.initialLocale} dictionaries={props.words.dictionaries} rtlLocales={studioRtlLocales}>
    <LocalizedShell {...props} />
  </I18nProvider>;
}

function LocalizedShell(props: StudioI18nProps) {
  const language = useWorkspaceLanguage({ api: props.api, runtime: props.runtime, unavailable: props.languageUnavailable, words: props.words });
  return <Shell {...props} language={language} />;
}
