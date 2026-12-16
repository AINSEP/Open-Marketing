import type { Locale } from '@open-marketing/contracts';
import { sharedUiDictionaries as shared } from './shared-ui-i18n.js';

// The list search and status filter on Campaigns, Activity, Creative and Leads.
// 'Status' reuses the packages dictionary's existing translation.
const keys = ['Search', 'All statuses', 'No matching results'] as const;
type Messages = readonly string[] & { readonly length: typeof keys.length };
const rows = {
  es: ['Buscar', 'Todos los estados', 'No hay resultados'],
  id: ['Cari', 'Semua status', 'Tidak ada hasil yang cocok'],
  de: ['Suchen', 'Alle Status', 'Keine passenden Ergebnisse'],
  'zh-CN': ['搜索', '全部状态', '没有匹配的结果'],
  'zh-TW': ['搜尋', '所有狀態', '沒有相符的結果'],
  'pt-BR': ['Pesquisar', 'Todos os status', 'Nenhum resultado correspondente'],
  ru: ['Поиск', 'Все статусы', 'Ничего не найдено'],
  fa: ['جستجو', 'همهٔ وضعیت‌ها', 'نتیجه‌ای پیدا نشد'],
  ar: ['بحث', 'كل الحالات', 'لا توجد نتائج مطابقة'],
  ja: ['検索', 'すべてのステータス', '一致する結果はありません'],
  ko: ['검색', '모든 상태', '일치하는 결과가 없습니다'],
  pl: ['Szukaj', 'Wszystkie stany', 'Brak pasujących wyników'],
  hu: ['Keresés', 'Minden állapot', 'Nincs találat'],
  fr: ['Rechercher', 'Tous les statuts', 'Aucun résultat correspondant'],
  uk: ['Пошук', 'Усі статуси', 'Нічого не знайдено'],
  tr: ['Ara', 'Tüm durumlar', 'Eşleşen sonuç yok'],
  th: ['ค้นหา', 'ทุกสถานะ', 'ไม่พบผลลัพธ์ที่ตรงกัน'],
  it: ['Cerca', 'Tutti gli stati', 'Nessun risultato corrispondente'],
  hi: ['खोजें', 'सभी स्थितियाँ', 'कोई मिलता-जुलता परिणाम नहीं'],
  ur: ['تلاش کریں', 'تمام حالتیں', 'کوئی مماثل نتیجہ نہیں'],
  bn: ['খুঁজুন', 'সব অবস্থা', 'মিলে যাওয়া কোনো ফল নেই'],
} as const satisfies Record<Exclude<Locale, 'en'>, Messages>;

export const sharedUiDictionaries: Record<Exclude<Locale, 'en'>, Record<string, string>> = Object.fromEntries(
  Object.entries(shared as Record<string, Record<string, string>>).map(([locale, messages]) => {
    const values = rows[locale as keyof typeof rows];
    return [locale, values ? { ...messages, ...Object.fromEntries(keys.map((key, index) => [key, values[index]])) } : messages];
  }),
) as Record<Exclude<Locale, 'en'>, Record<string, string>>;
