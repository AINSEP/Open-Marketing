import type { Locale } from '@open-marketing/contracts';

/** English source text is the lookup key and the English fallback. */
export const sharedUiDictionaries = {
  es: {
    "Page sections": "Secciones de la página",
    "Search": "Buscar",
    "All statuses": "Todos los estados",
    "No matching results": "No hay resultados coincidentes",
  },
  id: {
    "Page sections": "Bagian halaman",
    "Search": "Cari",
    "All statuses": "Semua status",
    "No matching results": "Tidak ada hasil yang cocok",
  },
  de: {
    "Page sections": "Seitenabschnitte",
    "Search": "Suchen",
    "All statuses": "Alle Status",
    "No matching results": "Keine passenden Ergebnisse",
  },
  "zh-CN": {
    "Page sections": "页面分区",
    "Search": "搜索",
    "All statuses": "所有状态",
    "No matching results": "没有匹配的结果",
  },
  "zh-TW": {
    "Page sections": "頁面區段",
    "Search": "搜尋",
    "All statuses": "所有狀態",
    "No matching results": "沒有符合的結果",
  },
  "pt-BR": {
    "Page sections": "Seções da página",
    "Search": "Pesquisar",
    "All statuses": "Todos os status",
    "No matching results": "Nenhum resultado correspondente",
  },
  ru: {
    "Page sections": "Разделы страницы",
    "Search": "Поиск",
    "All statuses": "Все статусы",
    "No matching results": "Нет подходящих результатов",
  },
  fa: {
    "Page sections": "بخش‌های صفحه",
    "Search": "جست‌وجو",
    "All statuses": "همه وضعیت‌ها",
    "No matching results": "نتیجه‌ای مطابق پیدا نشد",
  },
  ar: {
    "Page sections": "أقسام الصفحة",
    "Search": "بحث",
    "All statuses": "كل الحالات",
    "No matching results": "لا توجد نتائج مطابقة",
  },
  ja: {
    "Page sections": "ページセクション",
    "Search": "検索",
    "All statuses": "すべてのステータス",
    "No matching results": "一致する結果はありません",
  },
  ko: {
    "Page sections": "페이지 섹션",
    "Search": "검색",
    "All statuses": "모든 상태",
    "No matching results": "일치하는 결과가 없습니다",
  },
  pl: {
    "Page sections": "Sekcje strony",
    "Search": "Szukaj",
    "All statuses": "Wszystkie statusy",
    "No matching results": "Brak pasujących wyników",
  },
  hu: {
    "Page sections": "Oldalszakaszok",
    "Search": "Keresés",
    "All statuses": "Minden állapot",
    "No matching results": "Nincs egyező eredmény",
  },
  fr: {
    "Page sections": "Sections de la page",
    "Search": "Rechercher",
    "All statuses": "Tous les statuts",
    "No matching results": "Aucun résultat correspondant",
  },
  uk: {
    "Page sections": "Розділи сторінки",
    "Search": "Пошук",
    "All statuses": "Усі статуси",
    "No matching results": "Немає відповідних результатів",
  },
  tr: {
    "Page sections": "Sayfa bölümleri",
    "Search": "Ara",
    "All statuses": "Tüm durumlar",
    "No matching results": "Eşleşen sonuç yok",
  },
  th: {
    "Page sections": "ส่วนต่าง ๆ ของหน้า",
    "Search": "ค้นหา",
    "All statuses": "ทุกสถานะ",
    "No matching results": "ไม่มีผลลัพธ์ที่ตรงกัน",
  },
  it: {
    "Page sections": "Sezioni della pagina",
    "Search": "Cerca",
    "All statuses": "Tutti gli stati",
    "No matching results": "Nessun risultato corrispondente",
  },
  hi: {
    "Page sections": "पेज के सेक्शन",
    "Search": "खोजें",
    "All statuses": "सभी स्थितियाँ",
    "No matching results": "कोई मिलता-जुलता परिणाम नहीं",
  },
  ur: {
    "Page sections": "صفحے کے حصے",
    "Search": "تلاش",
    "All statuses": "تمام حالتیں",
    "No matching results": "کوئی مماثل نتیجہ نہیں",
  },
  bn: {
    "Page sections": "পৃষ্ঠার বিভাগ",
    "Search": "খুঁজুন",
    "All statuses": "সব অবস্থা",
    "No matching results": "কোনো মিলে যাওয়া ফলাফল নেই",
  },
} as const satisfies Readonly<Record<Exclude<Locale, 'en'>, Readonly<Record<string, string>>>>;
