import { I18nProvider } from '@jini-ai/ui';
import { OM_LOCALES, type Locale } from '@open-marketing/contracts';
import { Shell } from '../Shell.js';
import type { ShellProps } from '../Shell.hooks.js';
import { useWorkspaceLanguage } from './workspace-language.hooks.js';
import { mediaSharingDictionaries } from './media-sharing-i18n.js';
import { studioDictionaries, studioRtlLocales } from './studio-dictionaries.js';

const dictionaries = Object.fromEntries(OM_LOCALES.map(({ code }) =>
  [code, { ...studioDictionaries[code], ...mediaSharingDictionaries[code] }]));

export type StudioI18nProps = ShellProps & { initialLocale: Locale; languageUnavailable: boolean };

/** The provider is the only runtime writer of the document language and direction. */
export function StudioI18n(props: StudioI18nProps) {
  return <I18nProvider initialLocale={props.initialLocale} dictionaries={dictionaries} rtlLocales={studioRtlLocales}>
    <LocalizedShell {...props} />
  </I18nProvider>;
}

function LocalizedShell(props: StudioI18nProps) {
  const language = useWorkspaceLanguage({ api: props.api, unavailable: props.languageUnavailable });
  return <Shell {...props} language={language} />;
}
