import { OM_LOCALES, type Locale } from '@open-marketing/contracts';

export function replyLanguage({ locale }: { locale?: Locale }): string | undefined {
 if (!locale) return undefined;
 const language = OM_LOCALES.find(({ code }) => code === locale)?.label ?? locale;
 return `Reply in ${language} unless the operator explicitly asks for another reply language. Use ${language} for any approval explanation.`;
}
