import type { Locale } from '@open-marketing/contracts';
import { sharedUiDictionaries as shared } from './shared-ui-i18n.js';

// The list search and status filter on Campaigns, Activity, Creative and Leads, and the pages' retry button.
// 'Status' reuses the packages dictionary's existing translation.
const keys = ['Search', 'All statuses', 'No matching results', 'Try again'] as const;
type Messages = readonly string[] & { readonly length: typeof keys.length };
const rows = {
  es: ['Buscar', 'Todos los estados', 'No hay resultados', 'Intentar de nuevo'],
  id: ['Cari', 'Semua status', 'Tidak ada hasil yang cocok', 'Coba lagi'],
  de: ['Suchen', 'Alle Status', 'Keine passenden Ergebnisse', 'Erneut versuchen'],
  'zh-CN': ['搜索', '全部状态', '没有匹配的结果', '重试'],
  'zh-TW': ['搜尋', '所有狀態', '沒有相符的結果', '重試'],
  'pt-BR': ['Pesquisar', 'Todos os status', 'Nenhum resultado correspondente', 'Tentar novamente'],
  ru: ['Поиск', 'Все статусы', 'Ничего не найдено', 'Повторить'],
  fa: ['جستجو', 'همهٔ وضعیت‌ها', 'نتیجه‌ای پیدا نشد', 'تلاش دوباره'],
  ar: ['بحث', 'كل الحالات', 'لا توجد نتائج مطابقة', 'إعادة المحاولة'],
  ja: ['検索', 'すべてのステータス', '一致する結果はありません', '再試行'],
  ko: ['검색', '모든 상태', '일치하는 결과가 없습니다', '다시 시도'],
  pl: ['Szukaj', 'Wszystkie stany', 'Brak pasujących wyników', 'Spróbuj ponownie'],
  hu: ['Keresés', 'Minden állapot', 'Nincs találat', 'Próbálja újra'],
  fr: ['Rechercher', 'Tous les statuts', 'Aucun résultat correspondant', 'Réessayer'],
  uk: ['Пошук', 'Усі статуси', 'Нічого не знайдено', 'Спробувати знову'],
  tr: ['Ara', 'Tüm durumlar', 'Eşleşen sonuç yok', 'Tekrar dene'],
  th: ['ค้นหา', 'ทุกสถานะ', 'ไม่พบผลลัพธ์ที่ตรงกัน', 'ลองอีกครั้ง'],
  it: ['Cerca', 'Tutti gli stati', 'Nessun risultato corrispondente', 'Riprova'],
  hi: ['खोजें', 'सभी स्थितियाँ', 'कोई मिलता-जुलता परिणाम नहीं', 'फिर से कोशिश करें'],
  ur: ['تلاش کریں', 'تمام حالتیں', 'کوئی مماثل نتیجہ نہیں', 'دوبارہ کوشش کریں'],
  bn: ['খুঁজুন', 'সব অবস্থা', 'মিলে যাওয়া কোনো ফল নেই', 'আবার চেষ্টা করুন'],
} as const satisfies Record<Exclude<Locale, 'en'>, Messages>;

export const sharedUiDictionaries: Record<Exclude<Locale, 'en'>, Record<string, string>> = Object.fromEntries(
  Object.entries(shared as Record<string, Record<string, string>>).map(([locale, messages]) => {
    const values = rows[locale as keyof typeof rows];
    return [locale, values ? { ...messages, ...Object.fromEntries(keys.map((key, index) => [key, values[index]])) } : messages];
  }),
) as Record<Exclude<Locale, 'en'>, Record<string, string>>;
