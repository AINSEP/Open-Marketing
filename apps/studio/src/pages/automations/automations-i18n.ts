import type { Locale } from '@open-marketing/contracts';

/** English source text is the lookup key and the English fallback. */
export const automationsI18n = {
  "es": {
    "Automations could not open.": "No se pudieron abrir las automatizaciones.",
    "Open Agent Plugins": "Abrir Plugins del agente",
    "Opening automations…": "Abriendo automatizaciones…",
  },
  "id": {
    "Automations could not open.": "Otomatisasi tidak dapat dibuka.",
    "Open Agent Plugins": "Buka Plugin agen",
    "Opening automations…": "Membuka otomatisasi…",
  },
  "de": {
    "Automations could not open.": "Die Automatisierungen konnten nicht geöffnet werden.",
    "Open Agent Plugins": "Agenten-Plug-ins öffnen",
    "Opening automations…": "Automatisierungen werden geöffnet…",
  },
  "zh-CN": {
    "Automations could not open.": "无法打开自动化。",
    "Open Agent Plugins": "打开智能体插件",
    "Opening automations…": "正在打开自动化…",
  },
  "zh-TW": {
    "Automations could not open.": "無法開啟自動化。",
    "Open Agent Plugins": "開啟代理程式外掛",
    "Opening automations…": "正在開啟自動化…",
  },
  "pt-BR": {
    "Automations could not open.": "Não foi possível abrir as automações.",
    "Open Agent Plugins": "Abrir Plugins do agente",
    "Opening automations…": "Abrindo automações…",
  },
  "ru": {
    "Automations could not open.": "Не удалось открыть автоматизации.",
    "Open Agent Plugins": "Открыть плагины агента",
    "Opening automations…": "Открываем автоматизации…",
  },
  "fa": {
    "Automations could not open.": "خودکارسازی‌ها باز نشد.",
    "Open Agent Plugins": "باز کردن افزونه‌های عامل",
    "Opening automations…": "در حال باز کردن خودکارسازی‌ها…",
  },
  "ar": {
    "Automations could not open.": "تعذر فتح الأتمتة.",
    "Open Agent Plugins": "فتح المكوّنات الإضافية للوكيل",
    "Opening automations…": "جارٍ فتح الأتمتة…",
  },
  "ja": {
    "Automations could not open.": "自動化を開けませんでした。",
    "Open Agent Plugins": "エージェントプラグインを開く",
    "Opening automations…": "自動化を開いています…",
  },
  "ko": {
    "Automations could not open.": "자동화를 열 수 없습니다.",
    "Open Agent Plugins": "에이전트 플러그인 열기",
    "Opening automations…": "자동화를 여는 중…",
  },
  "pl": {
    "Automations could not open.": "Nie udało się otworzyć automatyzacji.",
    "Open Agent Plugins": "Otwórz wtyczki agenta",
    "Opening automations…": "Otwieranie automatyzacji…",
  },
  "hu": {
    "Automations could not open.": "Az automatizálások nem nyithatók meg.",
    "Open Agent Plugins": "Ügynökbővítmények megnyitása",
    "Opening automations…": "Automatizálások megnyitása…",
  },
  "fr": {
    "Automations could not open.": "Impossible d’ouvrir les automatisations.",
    "Open Agent Plugins": "Ouvrir les extensions d’agent",
    "Opening automations…": "Ouverture des automatisations…",
  },
  "uk": {
    "Automations could not open.": "Не вдалося відкрити автоматизації.",
    "Open Agent Plugins": "Відкрити плагіни агента",
    "Opening automations…": "Відкриваємо автоматизації…",
  },
  "tr": {
    "Automations could not open.": "Otomasyonlar açılamadı.",
    "Open Agent Plugins": "Aracı eklentilerini aç",
    "Opening automations…": "Otomasyonlar açılıyor…",
  },
  "th": {
    "Automations could not open.": "ไม่สามารถเปิดการทำงานอัตโนมัติได้",
    "Open Agent Plugins": "เปิดปลั๊กอินเอเจนต์",
    "Opening automations…": "กำลังเปิดการทำงานอัตโนมัติ…",
  },
  "it": {
    "Automations could not open.": "Impossibile aprire le automazioni.",
    "Open Agent Plugins": "Apri Plugin dell’agente",
    "Opening automations…": "Apertura delle automazioni…",
  },
  "hi": {
    "Automations could not open.": "ऑटोमेशन नहीं खुल सके।",
    "Open Agent Plugins": "एजेंट प्लगइन खोलें",
    "Opening automations…": "ऑटोमेशन खुल रहे हैं…",
  },
  "ur": {
    "Automations could not open.": "آٹومیشنز نہیں کھل سکیں۔",
    "Open Agent Plugins": "ایجنٹ پلگ اِنز کھولیں",
    "Opening automations…": "آٹومیشنز کھل رہی ہیں…",
  },
  "bn": {
    "Automations could not open.": "অটোমেশন খোলা যায়নি।",
    "Open Agent Plugins": "এজেন্ট প্লাগইন খুলুন",
    "Opening automations…": "অটোমেশন খোলা হচ্ছে…",
  },
} as const satisfies Readonly<Record<Exclude<Locale, 'en'>, Readonly<Record<string, string>>>>;
