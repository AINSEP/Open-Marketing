import { z } from 'zod';
import type { AddonSummary, CallContext, IntegrationSummary, Locale, Outcome, Page } from '@open-marketing/contracts';
import type { AccountBinding } from '@open-marketing/workspaces';
import type { AddonToolDependencies } from '../addon-tools.js';
import type { Integrations } from '../integrations.js';
import type { OwnerServices } from '../inbound/owner.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';

type Sources = {
    confirmations: Pick<OwnerServices['confirmations'], 'list'>;
    integrations?: Pick<Integrations, 'list'>;
    addons?: Pick<AddonToolDependencies['addons'], 'list'>;
    accountBindings?: NonNullable<OmFeatureServices['accountBindings']>;
    language?: OwnerServices['ownerLanguage'];
};
type Item = { kind: 'approval'; cardId: string; nextStep: string }
    | { kind: 'reconnect' | 'setup'; pluginId: string; connectionId: string; nextStep: string };
type Copy = readonly [approve: string, reconnect: string, setup: string, empty: string, unknown: string, truncated: string];
const copy: Record<Locale, Copy> = {
    en: ['Open the approval card and choose yes or no.', 'Reconnect this integration in Settings.', 'Choose an account for this connection in Settings.', 'Nothing is waiting for you.', 'Some sources could not be checked.', 'Only part of the list is shown.'],
    es: ['Abre la tarjeta de aprobación y elige sí o no.', 'Vuelve a conectar la integración en Ajustes.', 'Elige una cuenta para esta conexión en Ajustes.', 'No tienes nada pendiente.', 'No se pudieron consultar algunas fuentes.', 'Solo se muestra parte de la lista.'],
    id: ['Buka kartu persetujuan dan pilih ya atau tidak.', 'Sambungkan kembali integrasi ini di Pengaturan.', 'Pilih akun untuk koneksi ini di Pengaturan.', 'Tidak ada yang menunggu Anda.', 'Beberapa sumber tidak dapat diperiksa.', 'Hanya sebagian daftar yang ditampilkan.'],
    de: ['Öffne die Freigabekarte und wähle Ja oder Nein.', 'Verbinde die Integration in den Einstellungen erneut.', 'Wähle in den Einstellungen ein Konto für diese Verbindung aus.', 'Es steht nichts für dich an.', 'Einige Quellen konnten nicht geprüft werden.', 'Die Liste wird nur teilweise angezeigt.'],
    'zh-CN': ['打开审批卡片并选择是或否。', '在设置中重新连接此集成。', '在设置中为此连接选择账户。', '没有需要你处理的事项。', '部分来源无法检查。', '仅显示部分列表。'],
    'zh-TW': ['開啟審核卡片並選擇是或否。', '在設定中重新連接此整合。', '在設定中為此連線選擇帳戶。', '沒有需要你處理的事項。', '部分來源無法檢查。', '僅顯示部分清單。'],
    'pt-BR': ['Abra o cartão de aprovação e escolha sim ou não.', 'Reconecte a integração em Configurações.', 'Escolha uma conta para esta conexão em Configurações.', 'Nada está aguardando sua ação.', 'Algumas fontes não puderam ser verificadas.', 'Apenas parte da lista é exibida.'],
    ru: ['Откройте карточку подтверждения и выберите «Да» или «Нет».', 'Подключите интеграцию заново в настройках.', 'Выберите аккаунт для этого подключения в настройках.', 'Нет задач, требующих вашего внимания.', 'Некоторые источники не удалось проверить.', 'Показана только часть списка.'],
    fa: ['کارت تأیید را باز کنید و بله یا خیر را انتخاب کنید.', 'این یکپارچه‌سازی را در تنظیمات دوباره وصل کنید.', 'در تنظیمات حسابی برای این اتصال انتخاب کنید.', 'موردی در انتظار اقدام شما نیست.', 'بررسی برخی منابع ممکن نبود.', 'فقط بخشی از فهرست نمایش داده می‌شود.'],
    ar: ['افتح بطاقة الموافقة واختر نعم أو لا.', 'أعد ربط هذا التكامل في الإعدادات.', 'اختر حسابًا لهذا الاتصال في الإعدادات.', 'لا توجد مهام تنتظر إجراءً منك.', 'تعذر التحقق من بعض المصادر.', 'يُعرض جزء فقط من القائمة.'],
    ja: ['承認カードを開き、はいまたはいいえを選択してください。', '設定でこの連携を再接続してください。', '設定でこの接続に使うアカウントを選択してください。', '対応待ちの項目はありません。', '確認できなかった情報源があります。', '一覧の一部だけを表示しています。'],
    ko: ['승인 카드를 열고 예 또는 아니요를 선택하세요.', '설정에서 이 연동을 다시 연결하세요.', '설정에서 이 연결에 사용할 계정을 선택하세요.', '처리할 항목이 없습니다.', '일부 출처를 확인하지 못했습니다.', '목록의 일부만 표시됩니다.'],
    pl: ['Otwórz kartę zatwierdzenia i wybierz tak lub nie.', 'Połącz ponownie tę integrację w ustawieniach.', 'Wybierz w ustawieniach konto dla tego połączenia.', 'Nic nie czeka na Twoją decyzję.', 'Nie udało się sprawdzić niektórych źródeł.', 'Wyświetlono tylko część listy.'],
    hu: ['Nyisd meg a jóváhagyási kártyát, és válaszd az igent vagy a nemet.', 'Csatlakoztasd újra az integrációt a beállításokban.', 'Válassz fiókot ehhez a kapcsolathoz a beállításokban.', 'Semmi sem vár a beavatkozásodra.', 'Néhány forrás nem volt ellenőrizhető.', 'A lista csak részben látható.'],
    fr: ['Ouvrez la carte d’approbation et choisissez oui ou non.', 'Reconnectez cette intégration dans les paramètres.', 'Choisissez un compte pour cette connexion dans les paramètres.', 'Aucune action n’est en attente.', 'Certaines sources n’ont pas pu être vérifiées.', 'Seule une partie de la liste est affichée.'],
    uk: ['Відкрийте картку схвалення та виберіть «Так» або «Ні».', 'Повторно підключіть інтеграцію в налаштуваннях.', 'Виберіть обліковий запис для цього підключення в налаштуваннях.', 'Нічого не потребує ваших дій.', 'Деякі джерела не вдалося перевірити.', 'Показано лише частину списку.'],
    tr: ['Onay kartını açıp evet veya hayır seçin.', 'Bu entegrasyonu Ayarlar’dan yeniden bağlayın.', 'Ayarlar’da bu bağlantı için bir hesap seçin.', 'İşlem yapmanız gereken bir şey yok.', 'Bazı kaynaklar kontrol edilemedi.', 'Listenin yalnızca bir kısmı gösteriliyor.'],
    th: ['เปิดการ์ดอนุมัติแล้วเลือกใช่หรือไม่', 'เชื่อมต่อการผสานรวมนี้อีกครั้งในการตั้งค่า', 'เลือกบัญชีสำหรับการเชื่อมต่อนี้ในการตั้งค่า', 'ไม่มีรายการที่รอให้คุณดำเนินการ', 'ไม่สามารถตรวจสอบบางแหล่งข้อมูลได้', 'แสดงรายการเพียงบางส่วน'],
    it: ['Apri la scheda di approvazione e scegli sì o no.', 'Ricollega questa integrazione nelle impostazioni.', 'Scegli un account per questa connessione nelle impostazioni.', 'Non hai attività in sospeso.', 'Non è stato possibile verificare alcune fonti.', 'Viene mostrata solo una parte dell’elenco.'],
    hi: ['स्वीकृति कार्ड खोलें और हाँ या नहीं चुनें।', 'सेटिंग में इस इंटीग्रेशन को फिर से जोड़ें।', 'सेटिंग में इस कनेक्शन के लिए खाता चुनें।', 'आपके लिए कोई काम लंबित नहीं है।', 'कुछ स्रोतों की जाँच नहीं हो सकी।', 'सूची का केवल एक हिस्सा दिखाया गया है।'],
    ur: ['منظوری کا کارڈ کھولیں اور ہاں یا نہیں منتخب کریں۔', 'ترتیبات میں اس انضمام کو دوبارہ جوڑیں۔', 'ترتیبات میں اس کنکشن کے لیے اکاؤنٹ منتخب کریں۔', 'آپ کے لیے کوئی کام زیر التوا نہیں ہے۔', 'کچھ ذرائع کی جانچ نہیں ہو سکی۔', 'فہرست کا صرف ایک حصہ دکھایا گیا ہے۔'],
    bn: ['অনুমোদন কার্ড খুলে হ্যাঁ বা না বেছে নিন।', 'সেটিংসে এই ইন্টিগ্রেশনটি আবার সংযুক্ত করুন।', 'সেটিংসে এই সংযোগের জন্য একটি অ্যাকাউন্ট বেছে নিন।', 'আপনার জন্য কোনো কাজ অপেক্ষায় নেই।', 'কিছু উৎস পরীক্ষা করা যায়নি।', 'তালিকার কেবল একটি অংশ দেখানো হয়েছে।'],
};

async function readPage<T>({ read }: { read: () => Promise<Outcome<Page<T>> | undefined> | undefined }) {
    try {
        const result = await read();
        return result?.ok ? result.value : undefined;
    } catch {
        return undefined;
    }
}

function setupStatus({ plugins, bindings, pluginId, connectionId }: {
    plugins?: Page<AddonSummary>; bindings?: Page<AccountBinding>; pluginId: string; connectionId: string;
}) {
    if (bindings?.items.some(binding => binding.connectionId === connectionId && (!binding.pluginId || binding.pluginId === pluginId))) return 'bound';
    const plugin = plugins?.items.find(item => item.id === pluginId);
    if (plugin?.catalogFailed) return 'unknown';
    if (!plugin?.enabled || !plugin.accountKinds?.length) return 'skip';
    return bindings?.cursor ? 'truncated' : 'setup';
}

async function collectNeeds({ sources, context, signal }: { sources: Sources; context: CallContext; signal?: AbortSignal }) {
    const query = { limit: 20 };
    const options = { signal };
    const [approvals, integrations, plugins, bindings, locale] = await Promise.all([
        readPage({ read: () => sources.confirmations.list({ context, query }, options) }),
        readPage({ read: () => sources.integrations?.list({ context, query }, options) }),
        readPage({ read: () => sources.addons?.list({ context, query: { limit: 100, kind: 'agent-plugin' } }, options) }),
        readPage({ read: () => sources.accountBindings?.listAccountBindings?.({ context, query: { limit: 100 } }, options) }),
        sources.language?.read({ scope: context.scope }).catch(() => undefined),
    ]);
    const [approve, reconnect, setup, empty, unknown, truncated] = copy[locale?.ok ? locale.value : 'en'];
    const items: Item[] = (approvals?.items ?? []).map(({ cardId }) => ({ kind: 'approval', cardId, nextStep: approve }));
    const setupStatuses = addConnectionItems({ items, connections: integrations?.items ?? [], plugins, bindings, reconnect, setup });
    const pages = { approvals, integrations, accountBindings: bindings, pluginCatalog: plugins };
    const coverage = sourceCoverage({ pages, pluginUnknown: setupStatuses.has('unknown') });
    return { ok: true as const, value: { items, ...coverage, notices: listNotices({ items, ...coverage, empty, unknown, truncated }) } };
}

function sourceCoverage({ pages, pluginUnknown }: {
    pages: Record<string, { cursor: string | null } | undefined>; pluginUnknown: boolean;
}) {
    const unknownSources: string[] = [];
    const truncatedSources: string[] = [];
    for (const [source, page] of Object.entries(pages)) {
        if (!page || (source === 'pluginCatalog' && pluginUnknown)) unknownSources.push(source);
        if (page?.cursor) truncatedSources.push(source);
    }
    return { unknownSources, truncatedSources };
}

function listNotices({ items, unknownSources, truncatedSources, empty, unknown, truncated }: {
    items: readonly Item[]; unknownSources: readonly string[]; truncatedSources: readonly string[];
    empty: string; unknown: string; truncated: string;
}) {
    const notices: string[] = [];
    if (unknownSources.length) notices.push(unknown);
    if (truncatedSources.length) notices.push(truncated);
    if (!items.length && !notices.length) notices.push(empty);
    return notices;
}

function addConnectionItems({ items, connections, plugins, bindings, reconnect, setup }: {
    items: Item[]; connections: readonly IntegrationSummary[];
    plugins?: Page<AddonSummary>; bindings?: Page<AccountBinding>; reconnect: string; setup: string;
}) {
    const statuses = new Set<ReturnType<typeof setupStatus>>();
    for (const { pluginId, connectionId, status } of connections) {
        if (status === 'reconnect_required') {
            items.push({ kind: 'reconnect', pluginId, connectionId, nextStep: reconnect });
        }
        if (status !== 'saved' || !plugins || !bindings) continue;
        const result = setupStatus({ plugins, bindings, pluginId, connectionId });
        statuses.add(result);
        if (result === 'setup') items.push({ kind: 'setup', pluginId, connectionId, nextStep: setup });
    }
    return statuses;
}

/** One local page per source; setup absence is only inferred from a complete binding page. */
export function needsYouDefinition(sources: Sources) {
    return { ...serviceDefinition({
        name: 'om_needs_you_list', policy: 'read', schema: z.strictObject({}),
        capability: 'List what needs the workspace owner now. See pending approval cards, connections that need reconnecting, and connected ad or social plugins that still need an account. Each item has a next step. Report named unknown or truncated sources alongside any items found.',
        invoke: ({ context, signal }) => collectNeeds({ sources, context, signal }),
    }), search: { keywords: ['needs me', 'waiting for me', 'pending setup', 'requires my attention'],
        queries: ['What needs me?', 'What is waiting for my approval or setup?'] } };
}
