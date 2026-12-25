/** Small window shown while the owned server is still starting. The first start after an update restores every
 * plugin and can take minutes; without this the app shows nothing and looks broken. No preload, network or links. */
import type { Locale } from "@open-marketing/contracts";

/** Quick starts stay quiet. */
export const startingWindowDelayMs = 2000;

export const startingMessages: Record<Locale, string> = {
 en: "Starting. The first start after an update can take a few minutes.",
 es: "Iniciando. El primer inicio tras una actualización puede tardar unos minutos.",
 id: "Sedang memulai. Saat pertama kali dibuka setelah pembaruan, prosesnya bisa memakan waktu beberapa menit.",
 de: "Wird gestartet. Der erste Start nach einem Update kann einige Minuten dauern.",
 "zh-CN": "正在启动。更新后的首次启动可能需要几分钟。",
 "zh-TW": "正在啟動。更新後的首次啟動可能需要幾分鐘。",
 "pt-BR": "Iniciando. A primeira inicialização após uma atualização pode levar alguns minutos.",
 ru: "Запуск. Первый запуск после обновления может занять несколько минут.",
 fa: "در حال راه‌اندازی. اولین راه‌اندازی پس از به‌روزرسانی ممکن است چند دقیقه طول بکشد.",
 ar: "جارٍ التشغيل. قد يستغرق التشغيل الأول بعد التحديث بضع دقائق.",
 ja: "起動中です。更新後の初回起動には数分かかることがあります。",
 ko: "시작하는 중입니다. 업데이트 후 첫 실행은 몇 분 정도 걸릴 수 있습니다.",
 pl: "Uruchamianie. Pierwsze uruchomienie po aktualizacji może potrwać kilka minut.",
 hu: "Indítás. A frissítés utáni első indítás néhány percig is eltarthat.",
 fr: "Démarrage. Le premier démarrage après une mise à jour peut prendre quelques minutes.",
 uk: "Запуск. Перший запуск після оновлення може тривати кілька хвилин.",
 tr: "Başlatılıyor. Güncellemeden sonraki ilk açılış birkaç dakika sürebilir.",
 th: "กำลังเริ่มต้น การเปิดครั้งแรกหลังอัปเดตอาจใช้เวลาสองสามนาที",
 it: "Avvio in corso. Il primo avvio dopo un aggiornamento può richiedere alcuni minuti.",
 hi: "शुरू हो रहा है। अपडेट के बाद पहली बार शुरू होने में कुछ मिनट लग सकते हैं।",
 ur: "شروع ہو رہا ہے۔ اپ ڈیٹ کے بعد پہلی بار شروع ہونے میں چند منٹ لگ سکتے ہیں۔",
 bn: "চালু হচ্ছে। আপডেটের পর প্রথমবার চালু হতে কয়েক মিনিট লাগতে পারে।",
};

export interface StartingWindow {
 loadUrl(required: { url: string }): Promise<void>;
 show(): void;
 /** Safe to call after the user already closed the window. */
 destroy(): void;
}

export interface StartingWindowPorts {
 createWindow(required: { width: number; height: number; title: string }): StartingWindow;
 schedule(required: { callback: () => void; delayMs: number }): () => void;
}

/** The supported language for a system locale tag such as "de-AT", "zh-Hant-HK" or "pt-PT". */
export function startingLocale({ systemLocale }: { systemLocale: string }): Locale {
 const tags = Object.keys(startingMessages) as Locale[];
 const wanted = systemLocale.toLowerCase();
 const exact = tags.find(tag => tag.toLowerCase() === wanted);
 if (exact) return exact;
 const language = wanted.split("-")[0];
 if (language === "zh") return /-(hant|tw|hk|mo)\b/.test(wanted) ? "zh-TW" : "zh-CN";
 return tags.find(tag => tag.split("-")[0] === language) ?? "en";
}

/** The page: one translated line under a CSP that allows only its own inline style. */
export function startingHtml({ locale }: { locale: Locale }): string {
 const direction = ["ar", "fa", "ur"].includes(locale) ? "rtl" : "ltr";
 return `<!doctype html><html lang="${locale}" dir="${direction}"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Open Marketing</title>
<style>:root{color-scheme:light dark}body{font:15px system-ui,sans-serif;margin:28px;line-height:1.45}h1{font-size:18px;margin:0 0 12px}</style>
<h1>Open Marketing</h1>
<p>${startingMessages[locale]}</p>`;
}

/** Show the window only when starting outlasts the delay; dismiss it once the app is open or has failed.
 * @example const starting = announceStarting({ systemLocale: app.getLocale() }, ports); starting.dismiss();
 * @complexity O(1).
 */
export function announceStarting(required: { systemLocale: string }, ports: StartingWindowPorts): { dismiss(): void } {
 let window: StartingWindow | undefined;
 const cancel = ports.schedule({ delayMs: startingWindowDelayMs, callback: () => {
  const shown = ports.createWindow({ width: 420, height: 180, title: "Open Marketing" });
  window = shown;
  const url = `data:text/html;charset=utf-8,${encodeURIComponent(startingHtml({ locale: startingLocale(required) }))}`;
  void shown.loadUrl({ url }).then(() => {
   if (window === shown) shown.show();
  }, () => {
   // The startup sequence owns error reporting. A failed status page would be blank.
   if (window !== shown) return;
   window = undefined;
   shown.destroy();
  });
 } });
 return { dismiss: () => {
  cancel();
  window?.destroy();
  window = undefined;
 } };
}
