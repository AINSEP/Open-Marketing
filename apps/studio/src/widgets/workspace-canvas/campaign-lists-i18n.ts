import type { Locale } from '@open-marketing/contracts';
import { workspaceCanvasI18n as canvasMessages } from './media-sharing-i18n.js';

// Campaign hand controls on the campaign details page.
const keys = ['Pause at ad platform', 'Paused at the ad platform.'] as const;
type Messages = readonly string[] & { readonly length: typeof keys.length };
const rows = {
  es: ['Pausar en la plataforma de anuncios', 'Pausada en la plataforma de anuncios.'],
  id: ['Jeda di platform iklan', 'Dijeda di platform iklan.'],
  de: ['Auf der Werbeplattform pausieren', 'Auf der Werbeplattform pausiert.'],
  'zh-CN': ['在广告平台暂停', '已在广告平台暂停。'],
  'zh-TW': ['在廣告平台暫停', '已在廣告平台暫停。'],
  'pt-BR': ['Pausar na plataforma de anúncios', 'Pausada na plataforma de anúncios.'],
  ru: ['Приостановить на рекламной платформе', 'Приостановлено на рекламной платформе.'],
  fa: ['توقف در پلتفرم تبلیغاتی', 'در پلتفرم تبلیغاتی متوقف شد.'],
  ar: ['إيقاف مؤقت على منصة الإعلانات', 'تم الإيقاف المؤقت على منصة الإعلانات.'],
  ja: ['広告プラットフォームで一時停止', '広告プラットフォームで一時停止しました。'],
  ko: ['광고 플랫폼에서 일시중지', '광고 플랫폼에서 일시중지했습니다.'],
  pl: ['Wstrzymaj na platformie reklamowej', 'Wstrzymano na platformie reklamowej.'],
  hu: ['Szüneteltetés a hirdetési platformon', 'Szüneteltetve a hirdetési platformon.'],
  fr: ['Mettre en pause sur la plateforme publicitaire', 'Mise en pause sur la plateforme publicitaire.'],
  uk: ['Призупинити на рекламній платформі', 'Призупинено на рекламній платформі.'],
  tr: ['Reklam platformunda duraklat', 'Reklam platformunda duraklatıldı.'],
  th: ['หยุดชั่วคราวบนแพลตฟอร์มโฆษณา', 'หยุดชั่วคราวบนแพลตฟอร์มโฆษณาแล้ว'],
  it: ['Metti in pausa sulla piattaforma pubblicitaria', 'In pausa sulla piattaforma pubblicitaria.'],
  hi: ['विज्ञापन प्लेटफ़ॉर्म पर रोकें', 'विज्ञापन प्लेटफ़ॉर्म पर रोक दिया गया।'],
  ur: ['اشتہاری پلیٹ فارم پر روکیں', 'اشتہاری پلیٹ فارم پر روک دیا گیا۔'],
  bn: ['বিজ্ঞাপন প্ল্যাটফর্মে বিরতি দিন', 'বিজ্ঞাপন প্ল্যাটফর্মে বিরতি দেওয়া হয়েছে।'],
} as const satisfies Record<Exclude<Locale, 'en'>, Messages>;

export const workspaceCanvasI18n: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(canvasMessages).map(([locale, canvas]) => {
    const values = rows[locale as keyof typeof rows];
    const messages: Record<string, string> = values ? { ...canvas, ...Object.fromEntries(keys.map((key, index) => [key, values[index]])) } : canvas;
    return [locale, Object.fromEntries(Object.keys(messages).sort().map(key => [key, messages[key]]))];
  }),
);
