import { z } from 'zod';
import { type CallContext, type Locale, type TimeWindow, type ResultsProvider } from '@open-marketing/contracts';
import { visitSummaryWindowSchema, type VisitChannel, type WebEventService } from '@open-marketing/web-events';
import type { LeadsService } from '@open-marketing/leads';
import type { OwnerServices } from '../inbound/owner.js';
import { scopedReadContext, serviceDefinition } from './service-definition.js';

type Sources = {
    webEvents?: Pick<WebEventService, 'visitSummary'>;
    leads?: Pick<LeadsService, 'list'>;
    language?: OwnerServices['ownerLanguage'];
    providers?(input: { context: CallContext; window: TimeWindow; signal?: AbortSignal }): Promise<{ items: ResultsProvider[]; limited: boolean }>;
};
type ChannelLabels = readonly [string, string, string, string, string, string, string, string, string, string, string];
const channelIndex = {
    'Not tagged': 0, 'Other tagged': 1, Paid: 2, 'Paid search': 3, 'Organic search': 4, Social: 5,
    'Paid social': 6, Email: 7, Referral: 8, Display: 9, Affiliate: 10,
} as const satisfies Record<VisitChannel, number>;
const labels: Record<Locale, ChannelLabels> = {
    en: ['Not tagged', 'Other tagged', 'Paid', 'Paid search', 'Organic search', 'Social', 'Paid social', 'Email', 'Referral', 'Display', 'Affiliate'],
    es: ['Sin etiquetas', 'Otras etiquetas', 'De pago', 'Búsqueda de pago', 'Búsqueda orgánica', 'Redes sociales', 'Redes sociales de pago', 'Correo electrónico', 'Referencias', 'Publicidad gráfica', 'Afiliados'],
    id: ['Tanpa tag', 'Tag lain', 'Berbayar', 'Pencarian berbayar', 'Pencarian organik', 'Media sosial', 'Media sosial berbayar', 'Email', 'Rujukan', 'Iklan display', 'Afiliasi'],
    de: ['Ohne Tags', 'Andere Tags', 'Bezahlt', 'Bezahlte Suche', 'Organische Suche', 'Soziale Medien', 'Bezahlte soziale Medien', 'E-Mail', 'Verweise', 'Displaywerbung', 'Partnerprogramme'],
    'zh-CN': ['未标记', '其他标记', '付费', '付费搜索', '自然搜索', '社交媒体', '付费社交媒体', '电子邮件', '引荐', '展示广告', '联盟营销'],
    'zh-TW': ['未標記', '其他標記', '付費', '付費搜尋', '自然搜尋', '社群媒體', '付費社群媒體', '電子郵件', '推薦', '多媒體廣告', '聯盟行銷'],
    'pt-BR': ['Sem tags', 'Outras tags', 'Pago', 'Pesquisa paga', 'Pesquisa orgânica', 'Redes sociais', 'Redes sociais pagas', 'E-mail', 'Referências', 'Publicidade gráfica', 'Afiliados'],
    ru: ['Без меток', 'Другие метки', 'Платный трафик', 'Платный поиск', 'Органический поиск', 'Соцсети', 'Платные соцсети', 'Электронная почта', 'Реферальный трафик', 'Медийная реклама', 'Партнёрские программы'],
    fa: ['بدون برچسب', 'سایر برچسب‌ها', 'پولی', 'جست‌وجوی پولی', 'جست‌وجوی ارگانیک', 'شبکه‌های اجتماعی', 'شبکه‌های اجتماعی پولی', 'ایمیل', 'ارجاع', 'تبلیغات نمایشی', 'همکاری در فروش'],
    ar: ['بلا وسوم', 'وسوم أخرى', 'مدفوع', 'بحث مدفوع', 'بحث عضوي', 'وسائل التواصل', 'وسائل تواصل مدفوعة', 'بريد إلكتروني', 'إحالات', 'إعلانات صورية', 'تسويق بالعمولة'],
    ja: ['タグなし', 'その他のタグ', '有料', '有料検索', '自然検索', 'ソーシャル', '有料ソーシャル', 'メール', '参照サイト', 'ディスプレイ広告', 'アフィリエイト'],
    ko: ['태그 없음', '기타 태그', '유료', '유료 검색', '자연 검색', '소셜', '유료 소셜', '이메일', '추천', '디스플레이 광고', '제휴'],
    pl: ['Bez tagów', 'Inne tagi', 'Ruch płatny', 'Płatne wyszukiwanie', 'Wyszukiwanie organiczne', 'Media społecznościowe', 'Płatne media społecznościowe', 'E-mail', 'Odesłania', 'Reklamy displayowe', 'Programy partnerskie'],
    hu: ['Címkézetlen', 'Egyéb címkék', 'Fizetett', 'Fizetett keresés', 'Organikus keresés', 'Közösségi média', 'Fizetett közösségi média', 'E-mail', 'Hivatkozások', 'Display hirdetés', 'Partnerprogram'],
    fr: ['Sans balise', 'Autres balises', 'Payant', 'Recherche payante', 'Recherche organique', 'Réseaux sociaux', 'Réseaux sociaux payants', 'E-mail', 'Sites référents', 'Publicité display', 'Affiliation'],
    uk: ['Без міток', 'Інші мітки', 'Платний трафік', 'Платний пошук', 'Органічний пошук', 'Соцмережі', 'Платні соцмережі', 'Електронна пошта', 'Переходи за посиланнями', 'Медійна реклама', 'Партнерські програми'],
    tr: ['Etiketlenmemiş', 'Diğer etiketler', 'Ücretli', 'Ücretli arama', 'Organik arama', 'Sosyal medya', 'Ücretli sosyal medya', 'E-posta', 'Yönlendirme', 'Görüntülü reklam', 'Satış ortaklığı'],
    th: ['ไม่มีแท็ก', 'แท็กอื่น', 'แบบชำระเงิน', 'การค้นหาแบบชำระเงิน', 'การค้นหาแบบทั่วไป', 'โซเชียลมีเดีย', 'โซเชียลมีเดียแบบชำระเงิน', 'อีเมล', 'การอ้างอิง', 'โฆษณาดิสเพลย์', 'พันธมิตร'],
    it: ['Senza tag', 'Altri tag', 'A pagamento', 'Ricerca a pagamento', 'Ricerca organica', 'Social', 'Social a pagamento', 'E-mail', 'Siti di provenienza', 'Pubblicità display', 'Affiliazione'],
    hi: ['बिना टैग', 'अन्य टैग', 'सशुल्क', 'सशुल्क खोज', 'ऑर्गेनिक खोज', 'सोशल मीडिया', 'सशुल्क सोशल मीडिया', 'ईमेल', 'रेफ़रल', 'डिस्प्ले विज्ञापन', 'अफ़िलिएट'],
    ur: ['بغیر ٹیگ', 'دیگر ٹیگز', 'بامعاوضہ', 'بامعاوضہ تلاش', 'قدرتی تلاش', 'سوشل میڈیا', 'بامعاوضہ سوشل میڈیا', 'ای میل', 'حوالہ', 'ڈسپلے اشتہارات', 'افیلیئیٹ'],
    bn: ['ট্যাগ নেই', 'অন্য ট্যাগ', 'পেইড', 'পেইড সার্চ', 'অর্গানিক সার্চ', 'সোশ্যাল মিডিয়া', 'পেইড সোশ্যাল মিডিয়া', 'ইমেইল', 'রেফারেল', 'ডিসপ্লে বিজ্ঞাপন', 'অ্যাফিলিয়েট'],
};
type Notes = readonly [financial: string, visitorsPartial: string, leadsUnavailable: string];
const notes: Record<Locale, Notes> = {
    en: ['Sales, costs and returns are unavailable in this overview.', 'Visitor counts cover only the most recent 50,000 stored landings.', 'The new lead count is unavailable.'],
    es: ['Este resumen no incluye ventas, costes ni retornos.', 'El recuento cubre solo las 50.000 llegadas guardadas más recientes.', 'El número de nuevos contactos potenciales no está disponible.'],
    id: ['Penjualan, biaya, dan imbal hasil tidak tersedia di ringkasan ini.', 'Jumlah pengunjung hanya mencakup 50.000 kedatangan tersimpan terbaru.', 'Jumlah prospek baru tidak tersedia.'],
    de: ['Umsätze, Kosten und Renditen sind in dieser Übersicht nicht verfügbar.', 'Die Besucherzahlen decken nur die letzten 50.000 gespeicherten Einstiege ab.', 'Die Anzahl neuer Leads ist nicht verfügbar.'],
    'zh-CN': ['此概览不提供销售额、成本或回报数据。', '访客统计仅涵盖最近保存的 50,000 条到访记录。', '无法获取新增潜在客户数量。'],
    'zh-TW': ['此總覽不提供銷售額、成本或回報資料。', '訪客統計僅涵蓋最近儲存的 50,000 筆造訪記錄。', '無法取得新增潛在客戶數量。'],
    'pt-BR': ['Vendas, custos e retornos não estão disponíveis neste resumo.', 'A contagem abrange apenas as 50 mil chegadas salvas mais recentes.', 'A contagem de novos leads está indisponível.'],
    ru: ['В этом отчёте нет данных о продажах, расходах и окупаемости.', 'Учтены только 50 000 последних сохранённых заходов на сайт.', 'Количество новых лидов недоступно.'],
    fa: ['داده‌های فروش، هزینه و بازده در این گزارش در دسترس نیست.', 'شمارش بازدیدکنندگان فقط ۵۰٬۰۰۰ ورود ثبت‌شدهٔ اخیر را پوشش می‌دهد.', 'تعداد سرنخ‌های جدید در دسترس نیست.'],
    ar: ['لا تتوفر بيانات المبيعات أو التكاليف أو العوائد في هذا الملخص.', 'يشمل عدد الزوار أحدث ٥٠٬٠٠٠ وصول محفوظ فقط.', 'عدد العملاء المحتملين الجدد غير متاح.'],
    ja: ['この概要では売上、費用、収益率を確認できません。', '訪問者数は、保存された直近50,000件の流入に限ります。', '新規リード数を取得できません。'],
    ko: ['이 요약에서는 매출, 비용 및 수익률을 확인할 수 없습니다.', '방문자 수는 저장된 최근 유입 50,000건만 포함합니다.', '신규 리드 수를 확인할 수 없습니다.'],
    pl: ['W tym zestawieniu nie ma danych o sprzedaży, kosztach ani zwrocie.', 'Liczba odwiedzających obejmuje tylko 50 000 ostatnich zapisanych wejść.', 'Liczba nowych leadów jest niedostępna.'],
    hu: ['Ez az áttekintés nem tartalmaz értékesítési, költség- vagy megtérülési adatokat.', 'A látogatószám csak a legutóbbi 50 000 mentett érkezést veszi figyelembe.', 'Az új érdeklődők száma nem érhető el.'],
    fr: ['Les ventes, les coûts et la rentabilité ne sont pas disponibles dans cet aperçu.', 'Le décompte couvre uniquement les 50 000 dernières arrivées enregistrées.', 'Le nombre de nouveaux prospects est indisponible.'],
    uk: ['У цьому огляді немає даних про продажі, витрати та окупність.', 'Підрахунок охоплює лише 50 000 останніх збережених заходів на сайт.', 'Кількість нових лідів недоступна.'],
    tr: ['Satış, maliyet ve getiri bilgileri bu özette yok.', 'Ziyaretçi sayısı yalnızca son kaydedilen 50.000 girişi kapsar.', 'Yeni potansiyel müşteri sayısı kullanılamıyor.'],
    th: ['ภาพรวมนี้ไม่มีข้อมูลยอดขาย ต้นทุน หรือผลตอบแทน', 'ยอดผู้เข้าชมครอบคลุมเฉพาะการเข้าเว็บไซต์ล่าสุด 50,000 รายการที่บันทึกไว้', 'ไม่สามารถแสดงจำนวนลีดใหม่ได้'],
    it: ['Vendite, costi e rendimenti non sono disponibili in questo riepilogo.', 'Il conteggio include solo gli ultimi 50.000 arrivi salvati.', 'Il numero di nuovi lead non è disponibile.'],
    hi: ['इस सारांश में बिक्री, लागत और रिटर्न के आँकड़े उपलब्ध नहीं हैं।', 'आगंतुकों की गिनती में केवल हाल की 50,000 सहेजी गई लैंडिंग शामिल हैं।', 'नई लीड की संख्या उपलब्ध नहीं है।'],
    ur: ['اس خلاصے میں فروخت، لاگت اور منافع کے اعداد دستیاب نہیں ہیں۔', 'وزٹرز کی گنتی میں صرف حالیہ 50,000 محفوظ آمدیں شامل ہیں۔', 'نئی لیڈز کی تعداد دستیاب نہیں ہے۔'],
    bn: ['এই সারাংশে বিক্রি, খরচ ও রিটার্নের তথ্য নেই।', 'ভিজিটর গণনায় শুধু সর্বশেষ সংরক্ষিত ৫০,০০০টি সাইটে আগমন ধরা হয়েছে।', 'নতুন লিডের সংখ্যা পাওয়া যায়নি।'],
};

async function readLeadCount({ leads, context, window, signal }: {
    leads?: Sources['leads']; context: CallContext; window: TimeWindow; signal?: AbortSignal;
}) {
    if (!leads) return null;
    let count = 0;
    let cursor: string | undefined;
    // The inbox port orders by lead ID. Count each page without retaining the lead records.
    while (!signal?.aborted) {
        const page = await leads.list({ context, query: { createdAt: window, page: { limit: 100, cursor } } }, { signal });
        if (!page.ok) return null;
        count += page.value.items.length;
        const next = page.value.cursor;
        if (next === null) return count;
        if (cursor !== undefined && next <= cursor) return null;
        cursor = next;
    }
    return null;
}

async function overview({ webEvents, leads, language, providers, context, window, signal }: {
    webEvents: NonNullable<Sources['webEvents']>; leads?: Sources['leads']; language?: Sources['language']; providers?: Sources['providers'];
    context: CallContext; window: TimeWindow; signal?: AbortSignal;
}) {
    const [visits, newLeads, external, locale] = await Promise.all([
        webEvents.visitSummary({ context: scopedReadContext({ context }), window }, { signal }),
        readLeadCount({ leads, context: scopedReadContext({ context }), window, signal }).catch(() => { /* The response marks the count unavailable and still returns visitor evidence. */ return null; }),
        providers?.({ context, window, signal }).catch(() => { /* Keep the first-party results when provider discovery fails. */ return { items: [], limited: true }; }),
        language?.read({ scope: context.scope }).catch(() => { /* Use the default language when the optional preference cannot be read. */ return undefined; }),
    ]);
    if (!visits.ok) return visits;
    const selected = locale?.ok ? locale.value : 'en';
    const [financial, visitorsPartial, leadsUnavailable] = notes[selected];
    // Project aggregates only. The optional repository detail is deliberately kept off the wire.
    const rows = visits.value.rows.map(({ channel, visitors }) => ({ channel: labels[selected][channelIndex[channel]], visitors }));
    const hasSales = external?.items.some(item => item.kind === 'sales.summary.v1' && item.summary !== null);
    const notices = hasSales ? [] : [financial];
    if (visits.value.partial) notices.push(visitorsPartial);
    if (newLeads === null) notices.push(leadsUnavailable);
    return { ok: true as const, value: { window, partial: visits.value.partial, rows, newLeads, notices, ...(external && { providers: external.items, providersLimited: external.limited }) } };
}

/** First-party counts and bound provider summaries share the same half-open window. */
export function resultsDefinitions({ webEvents, leads, language, providers }: Sources) {
    if (!webEvents) return [];
    return [{ ...serviceDefinition({
        name: 'om_results_overview', policy: 'read', preservePrincipal: true,
        schema: z.strictObject({ window: visitSummaryWindowSchema.describe('Start (inclusive) and end (exclusive) in Unix epoch milliseconds, up to 366 days. Use the workspace calendar for relative dates.') }),
        capability: `Summarize website visitors, new leads and connected traffic or sales reports for a period.
Use when: the user asks about website traffic, visitor channels, new leads or sales for a period.
Don't use when: the question is about ad spend or returns; use saved campaign results for spend.
Arguments: a window with start (inclusive) and end (exclusive) in Unix epoch milliseconds.
Returns: first-party visitors by saved UTM channel, each counted once by their earliest included landing (Not tagged when tags are missing), leads added to the inbox, and separate summaries for connected provider accounts. Mention partial coverage or unavailable data. Keep distinct visitor counts and currencies separate.
Side effects: none.
Fails when: the window is invalid or longer than 366 days, or visit records cannot be read`,
        invoke: ({ context, value, signal }) => overview({ webEvents, leads, language, providers, context, window: value.window, signal }),
    }), search: { keywords: ['website traffic', 'visitor sources', 'visitors by channel', 'new lead count', 'UTM'],
        queries: ['Where did my visitors come from this month?', 'Show website visitors by channel and how many new leads we got.'] } }];
}
