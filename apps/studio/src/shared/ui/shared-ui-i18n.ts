import type { Locale } from '@open-marketing/contracts';

/** English source text is the lookup key and the English fallback. */
export const sharedUiDictionaries = {
  es: {
    "Page sections": "Secciones de la página",
  },
  id: {
    "Page sections": "Bagian halaman",
  },
  de: {
    "Page sections": "Seitenabschnitte",
  },
  "zh-CN": {
    "Page sections": "页面分区",
  },
  "zh-TW": {
    "Page sections": "頁面區段",
  },
  "pt-BR": {
    "Page sections": "Seções da página",
  },
  ru: {
    "Page sections": "Разделы страницы",
  },
  fa: {
    "Page sections": "بخش‌های صفحه",
  },
  ar: {
    "Page sections": "أقسام الصفحة",
  },
  ja: {
    "Page sections": "ページセクション",
  },
  ko: {
    "Page sections": "페이지 섹션",
  },
  pl: {
    "Page sections": "Sekcje strony",
  },
  hu: {
    "Page sections": "Oldalszakaszok",
  },
  fr: {
    "Page sections": "Sections de la page",
  },
  uk: {
    "Page sections": "Розділи сторінки",
  },
  tr: {
    "Page sections": "Sayfa bölümleri",
  },
  th: {
    "Page sections": "ส่วนต่าง ๆ ของหน้า",
  },
  it: {
    "Page sections": "Sezioni della pagina",
  },
  hi: {
    "Page sections": "पेज के सेक्शन",
  },
  ur: {
    "Page sections": "صفحے کے حصے",
  },
  bn: {
    "Page sections": "পৃষ্ঠার বিভাগ",
  },
} as const satisfies Readonly<Record<Exclude<Locale, 'en'>, Readonly<Record<string, string>>>>;
