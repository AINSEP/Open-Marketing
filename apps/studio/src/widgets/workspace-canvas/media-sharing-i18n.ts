import type { Locale } from '@open-marketing/contracts';
import { workspaceCanvasI18n as canvasMessages } from './workspace-canvas-i18n.js';

const keys = [
  'Share', 'Share media', 'Share via', 'Never expires', '{count} days', 'Create share link',
  'Link expired', 'Share unconfirmed', 'Copied', 'Copy', 'Stop sharing', 'Could not copy the link.', 'Could not open sign-in',
] as const;
type Messages = readonly string[] & { readonly length: typeof keys.length };
const rows = {
  es: ['Compartir', 'Compartir archivo', 'Compartir mediante', 'Nunca caduca', '{count} días', 'Crear enlace para compartir',
    'El enlace ha caducado', 'No se pudo confirmar que se compartió', 'Copiado', 'Copiar', 'Dejar de compartir', 'No se pudo copiar el enlace.', 'No se pudo abrir el inicio de sesión'],
  id: ['Bagikan', 'Bagikan media', 'Bagikan melalui', 'Tidak pernah kedaluwarsa', '{count} hari', 'Buat tautan berbagi',
    'Tautan kedaluwarsa', 'Berbagi belum terkonfirmasi', 'Disalin', 'Salin', 'Berhenti berbagi', 'Tautan tidak dapat disalin.', 'Halaman masuk tidak dapat dibuka'],
  de: ['Teilen', 'Datei teilen', 'Teilen über', 'Läuft nie ab', '{count} Tage', 'Freigabelink erstellen',
    'Link abgelaufen', 'Freigabe unbestätigt', 'Kopiert', 'Kopieren', 'Freigabe beenden', 'Der Link konnte nicht kopiert werden.', 'Die Anmeldung konnte nicht geöffnet werden'],
  'zh-CN': ['分享', '分享媒体', '分享方式', '永不过期', '{count} 天', '创建分享链接',
    '链接已过期', '分享尚未确认', '已复制', '复制', '停止分享', '无法复制链接。', '无法打开登录页面'],
  'zh-TW': ['分享', '分享媒體', '分享方式', '永不過期', '{count} 天', '建立分享連結',
    '連結已過期', '分享尚未確認', '已複製', '複製', '停止分享', '無法複製連結。', '無法開啟登入頁面'],
  'pt-BR': ['Compartilhar', 'Compartilhar mídia', 'Compartilhar por', 'Nunca expira', '{count} dias', 'Criar link de compartilhamento',
    'Link expirado', 'Compartilhamento não confirmado', 'Copiado', 'Copiar', 'Parar de compartilhar', 'Não foi possível copiar o link.', 'Não foi possível abrir a página de login'],
  ru: ['Поделиться', 'Поделиться файлом', 'Поделиться через', 'Бессрочно', '{count} дн.', 'Создать ссылку для доступа',
    'Срок действия ссылки истёк', 'Доступ не подтверждён', 'Скопировано', 'Копировать', 'Закрыть доступ', 'Не удалось скопировать ссылку.', 'Не удалось открыть страницу входа'],
  fa: ['اشتراک‌گذاری', 'اشتراک‌گذاری رسانه', 'اشتراک‌گذاری از طریق', 'بدون انقضا', '{count} روز', 'ایجاد پیوند اشتراک‌گذاری',
    'پیوند منقضی شده است', 'اشتراک‌گذاری تأیید نشده است', 'کپی شد', 'کپی', 'توقف اشتراک‌گذاری', 'پیوند کپی نشد.', 'صفحه ورود باز نشد'],
  ar: ['مشاركة', 'مشاركة الوسائط', 'المشاركة عبر', 'بلا انتهاء', '{count} يوم', 'إنشاء رابط مشاركة',
    'انتهت صلاحية الرابط', 'لم تتأكد المشاركة', 'تم النسخ', 'نسخ', 'إيقاف المشاركة', 'تعذّر نسخ الرابط.', 'تعذّر فتح صفحة تسجيل الدخول'],
  ja: ['共有', 'メディアを共有', '共有先', '無期限', '{count} 日', '共有リンクを作成',
    'リンクの有効期限切れ', '共有を確認できませんでした', 'コピーしました', 'コピー', '共有を停止', 'リンクをコピーできませんでした。', 'ログイン画面を開けませんでした'],
  ko: ['공유', '미디어 공유', '공유 서비스', '만료되지 않음', '{count}일', '공유 링크 만들기',
    '링크 만료', '공유 여부를 확인하지 못했습니다', '복사됨', '복사', '공유 중지', '링크를 복사할 수 없습니다.', '로그인 화면을 열 수 없습니다'],
  pl: ['Udostępnij', 'Udostępnij multimedia', 'Udostępnij przez', 'Bez terminu ważności', '{count} dni', 'Utwórz link do udostępnienia',
    'Link wygasł', 'Nie potwierdzono udostępnienia', 'Skopiowano', 'Kopiuj', 'Zatrzymaj udostępnianie', 'Nie udało się skopiować linku.', 'Nie udało się otworzyć strony logowania'],
  hu: ['Megosztás', 'Média megosztása', 'Megosztás ezen keresztül', 'Nem jár le', '{count} nap', 'Megosztási hivatkozás létrehozása',
    'A hivatkozás lejárt', 'A megosztás nincs megerősítve', 'Másolva', 'Másolás', 'Megosztás leállítása', 'A hivatkozás másolása nem sikerült.', 'A bejelentkezési oldal nem nyitható meg'],
  fr: ['Partager', 'Partager le fichier', 'Partager via', 'Sans expiration', '{count} jours', 'Créer un lien de partage',
    'Le lien a expiré', 'Partage non confirmé', 'Copié', 'Copier', 'Arrêter le partage', 'Impossible de copier le lien.', 'Impossible d’ouvrir la page de connexion'],
  uk: ['Поділитися', 'Поділитися файлом', 'Поділитися через', 'Безстроково', '{count} дн.', 'Створити посилання для доступу',
    'Термін дії посилання минув', 'Доступ не підтверджено', 'Скопійовано', 'Копіювати', 'Закрити доступ', 'Не вдалося скопіювати посилання.', 'Не вдалося відкрити сторінку входу'],
  tr: ['Paylaş', 'Medyayı paylaş', 'Şununla paylaş', 'Süresiz', '{count} gün', 'Paylaşım bağlantısı oluştur',
    'Bağlantının süresi doldu', 'Paylaşım doğrulanamadı', 'Kopyalandı', 'Kopyala', 'Paylaşımı durdur', 'Bağlantı kopyalanamadı.', 'Oturum açma sayfası açılamadı'],
  th: ['แชร์', 'แชร์สื่อ', 'แชร์ผ่าน', 'ไม่มีวันหมดอายุ', '{count} วัน', 'สร้างลิงก์แชร์',
    'ลิงก์หมดอายุแล้ว', 'ยังไม่ได้ยืนยันการแชร์', 'คัดลอกแล้ว', 'คัดลอก', 'หยุดแชร์', 'ไม่สามารถคัดลอกลิงก์ได้', 'ไม่สามารถเปิดหน้าเข้าสู่ระบบได้'],
  it: ['Condividi', 'Condividi file', 'Condividi tramite', 'Nessuna scadenza', '{count} giorni', 'Crea link di condivisione',
    'Link scaduto', 'Condivisione non confermata', 'Copiato', 'Copia', 'Interrompi la condivisione', 'Impossibile copiare il link.', 'Impossibile aprire la pagina di accesso'],
  hi: ['शेयर करें', 'मीडिया शेयर करें', 'इसके ज़रिए शेयर करें', 'कभी समाप्त नहीं होगा', '{count} दिन', 'शेयर लिंक बनाएँ',
    'लिंक की अवधि समाप्त हो गई', 'शेयर करने की पुष्टि नहीं हुई', 'कॉपी हो गया', 'कॉपी करें', 'शेयर करना बंद करें', 'लिंक कॉपी नहीं हो सका।', 'साइन-इन पेज नहीं खुल सका'],
  ur: ['شیئر کریں', 'میڈیا شیئر کریں', 'کے ذریعے شیئر کریں', 'میعاد ختم نہیں ہوگی', '{count} دن', 'شیئر لنک بنائیں',
    'لنک کی میعاد ختم ہوگئی', 'شیئر کرنے کی تصدیق نہیں ہوئی', 'کاپی ہوگیا', 'کاپی کریں', 'شیئر کرنا بند کریں', 'لنک کاپی نہیں ہو سکا۔', 'سائن ان کا صفحہ نہیں کھل سکا'],
  bn: ['শেয়ার করুন', 'মিডিয়া শেয়ার করুন', 'যার মাধ্যমে শেয়ার করবেন', 'মেয়াদ শেষ হবে না', '{count} দিন', 'শেয়ার লিংক তৈরি করুন',
    'লিংকের মেয়াদ শেষ হয়েছে', 'শেয়ার নিশ্চিত হয়নি', 'কপি হয়েছে', 'কপি করুন', 'শেয়ার বন্ধ করুন', 'লিংকটি কপি করা যায়নি।', 'সাইন-ইন পৃষ্ঠা খোলা যায়নি'],
} as const satisfies Record<Exclude<Locale, 'en'>, Messages>;

export const workspaceCanvasI18n: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(canvasMessages).map(([locale, canvas]) => {
    const values = rows[locale as keyof typeof rows];
    const messages: Record<string, string> = { ...canvas, ...Object.fromEntries(keys.map((key, index) => [key, values[index]])) };
    return [locale, Object.fromEntries(Object.keys(messages).sort().map(key => [key, messages[key]]))];
  }),
);
