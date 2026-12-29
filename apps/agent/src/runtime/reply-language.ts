import { replyLengthGuidance } from '@jini-ai/core/contracts/agents/reply-length';
import { OM_LOCALES, type Locale, type StartRunRequest } from '@open-marketing/contracts';

export function replyLanguage({ locale }: { locale?: Locale }): string | undefined {
 if (!locale) return undefined;
 const language = OM_LOCALES.find(({ code }) => code === locale)?.label ?? locale;
 return `Reply in ${language} unless the operator explicitly asks for another reply language. Use ${language} for any approval explanation.`;
}

/** System instructions for the person's reply settings, shared by the CLI and API-key paths. */
export function replyGuidance({ locale, replyLength }: { locale?: Locale; replyLength?: StartRunRequest['replyLength'] }): string[] {
 return [replyLanguage({ locale }), replyLength && replyLengthGuidance({ replyLength })].filter((line): line is string => Boolean(line));
}
