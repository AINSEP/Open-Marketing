import type { Locale } from '@open-marketing/contracts';

/** English source text is the lookup key and the English fallback. */
export const sharedUiDictionaries = {
  es: {
    "Page sections": "Secciones de la página",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  id: {
    "Page sections": "Bagian halaman",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  de: {
    "Page sections": "Seitenabschnitte",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  "zh-CN": {
    "Page sections": "页面分区",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  "zh-TW": {
    "Page sections": "頁面區段",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  "pt-BR": {
    "Page sections": "Seções da página",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  ru: {
    "Page sections": "Разделы страницы",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  fa: {
    "Page sections": "بخش‌های صفحه",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  ar: {
    "Page sections": "أقسام الصفحة",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  ja: {
    "Page sections": "ページセクション",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  ko: {
    "Page sections": "페이지 섹션",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  pl: {
    "Page sections": "Sekcje strony",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  hu: {
    "Page sections": "Oldalszakaszok",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  fr: {
    "Page sections": "Sections de la page",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  uk: {
    "Page sections": "Розділи сторінки",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  tr: {
    "Page sections": "Sayfa bölümleri",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  th: {
    "Page sections": "ส่วนต่าง ๆ ของหน้า",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  it: {
    "Page sections": "Sezioni della pagina",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  hi: {
    "Page sections": "पेज के सेक्शन",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  ur: {
    "Page sections": "صفحے کے حصے",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
  bn: {
    "Page sections": "পৃষ্ঠার বিভাগ",
    "The server sent a reply the app could not read.": "The server sent a reply the app could not read.",
  },
} as const satisfies Readonly<Record<Exclude<Locale, 'en'>, Readonly<Record<string, string>>>>;
