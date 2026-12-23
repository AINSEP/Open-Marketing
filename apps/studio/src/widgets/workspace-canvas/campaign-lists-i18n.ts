import type { Locale } from '@open-marketing/contracts';
import { workspaceCanvasI18n as canvasMessages } from './media-sharing-i18n.js';

// Campaign hand controls on the campaign details page.
const keys = ['Pause at ad platform', 'Paused at the ad platform.', 'The pause may already have taken effect. It is safe to try again.'] as const;
type Messages = readonly string[] & { readonly length: typeof keys.length };
const rows = {
  es: ['Pausar en la plataforma de anuncios', 'Pausada en la plataforma de anuncios.', 'Es posible que la pausa ya se haya aplicado. Puedes volver a intentarlo sin riesgo.'],
  id: ['Jeda di platform iklan', 'Dijeda di platform iklan.', 'Jeda mungkin sudah berlaku. Aman untuk mencoba lagi.'],
  de: ['Auf der Werbeplattform pausieren', 'Auf der Werbeplattform pausiert.', 'Die Pause ist möglicherweise bereits wirksam. Sie können es gefahrlos erneut versuchen.'],
  'zh-CN': ['在广告平台暂停', '已在广告平台暂停。', '暂停可能已经生效。可以放心重试。'],
  'zh-TW': ['在廣告平台暫停', '已在廣告平台暫停。', '暫停可能已經生效。可以放心重試。'],
  'pt-BR': ['Pausar na plataforma de anúncios', 'Pausada na plataforma de anúncios.', 'A pausa pode já estar em vigor. É seguro tentar novamente.'],
  ru: ['Приостановить на рекламной платформе', 'Приостановлено на рекламной платформе.', 'Пауза, возможно, уже действует. Можно безопасно повторить попытку.'],
  fa: ['توقف در پلتفرم تبلیغاتی', 'در پلتفرم تبلیغاتی متوقف شد.', 'ممکن است توقف از قبل اعمال شده باشد. تلاش دوباره بی‌خطر است.'],
  ar: ['إيقاف مؤقت على منصة الإعلانات', 'تم الإيقاف المؤقت على منصة الإعلانات.', 'ربما يكون الإيقاف المؤقت قد تم بالفعل. يمكنك المحاولة مرة أخرى بأمان.'],
  ja: ['広告プラットフォームで一時停止', '広告プラットフォームで一時停止しました。', '一時停止はすでに反映されている可能性があります。もう一度試しても問題ありません。'],
  ko: ['광고 플랫폼에서 일시중지', '광고 플랫폼에서 일시중지했습니다.', '일시중지가 이미 적용되었을 수 있습니다. 다시 시도해도 안전합니다.'],
  pl: ['Wstrzymaj na platformie reklamowej', 'Wstrzymano na platformie reklamowej.', 'Wstrzymanie mogło już zadziałać. Można bezpiecznie spróbować ponownie.'],
  hu: ['Szüneteltetés a hirdetési platformon', 'Szüneteltetve a hirdetési platformon.', 'A szüneteltetés lehet, hogy már érvénybe lépett. Biztonságosan megpróbálhatja újra.'],
  fr: ['Mettre en pause sur la plateforme publicitaire', 'Mise en pause sur la plateforme publicitaire.', 'La mise en pause a peut-être déjà pris effet. Vous pouvez réessayer sans risque.'],
  uk: ['Призупинити на рекламній платформі', 'Призупинено на рекламній платформі.', 'Призупинення, можливо, вже діє. Можна безпечно повторити спробу.'],
  tr: ['Reklam platformunda duraklat', 'Reklam platformunda duraklatıldı.', 'Duraklatma zaten geçerli olmuş olabilir. Güvenle tekrar deneyebilirsiniz.'],
  th: ['หยุดชั่วคราวบนแพลตฟอร์มโฆษณา', 'หยุดชั่วคราวบนแพลตฟอร์มโฆษณาแล้ว', 'การหยุดชั่วคราวอาจมีผลแล้ว ลองอีกครั้งได้อย่างปลอดภัย'],
  it: ['Metti in pausa sulla piattaforma pubblicitaria', 'In pausa sulla piattaforma pubblicitaria.', 'La pausa potrebbe essere già attiva. Puoi riprovare senza rischi.'],
  hi: ['विज्ञापन प्लेटफ़ॉर्म पर रोकें', 'विज्ञापन प्लेटफ़ॉर्म पर रोक दिया गया।', 'हो सकता है कि रोक पहले ही लागू हो चुकी हो। दोबारा कोशिश करना सुरक्षित है।'],
  ur: ['اشتہاری پلیٹ فارم پر روکیں', 'اشتہاری پلیٹ فارم پر روک دیا گیا۔', 'ممکن ہے کہ توقف پہلے ہی لاگو ہو چکا ہو۔ دوبارہ کوشش کرنا محفوظ ہے۔'],
  bn: ['বিজ্ঞাপন প্ল্যাটফর্মে বিরতি দিন', 'বিজ্ঞাপন প্ল্যাটফর্মে বিরতি দেওয়া হয়েছে।', 'বিরতি হয়তো ইতিমধ্যেই কার্যকর হয়েছে। আবার চেষ্টা করা নিরাপদ।'],
} as const satisfies Record<Exclude<Locale, 'en'>, Messages>;

export const workspaceCanvasI18n: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(canvasMessages).map(([locale, canvas]) => {
    const values = rows[locale as keyof typeof rows];
    const messages: Record<string, string> = values ? { ...canvas, ...Object.fromEntries(keys.map((key, index) => [key, values[index]])) } : canvas;
    return [locale, Object.fromEntries(Object.keys(messages).sort().map(key => [key, messages[key]]))];
  }),
);
