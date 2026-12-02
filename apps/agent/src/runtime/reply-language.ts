import type { Locale } from '@open-marketing/contracts';

const nativeNames = {
 es: 'español', id: 'Bahasa Indonesia', de: 'Deutsch', 'zh-CN': '简体中文', 'zh-TW': '繁體中文',
 'pt-BR': 'português do Brasil', ru: 'русский', fa: 'فارسی', ar: 'العربية', ja: '日本語',
 ko: '한국어', pl: 'polski', hu: 'magyar', fr: 'français', uk: 'українська', tr: 'Türkçe',
 th: 'ไทย', it: 'italiano', hi: 'हिन्दी', ur: 'اردو', bn: 'বাংলা',
} satisfies Record<Exclude<Locale, 'en'>, string>;

export function replyLanguage({ locale }: { locale?: Locale }): string | undefined {
 if (!locale || locale === 'en') return undefined;
 return `Reply in ${nativeNames[locale]} unless the user writes in another language.`;
}
