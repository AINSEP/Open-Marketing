import type { Locale } from '@open-marketing/contracts';

const keys = [
  'Working on screen', 'Working in background', 'Watch paused', 'Resume watch',
  'Unsent', 'Pending', 'Applied', 'Outcome unknown',
  'Run in background', 'This action is available in background.',
] as const;
type Copy<Keys extends readonly string[]> = { [Index in keyof Keys]: string };
const translations = {
  es: ['Trabajando en pantalla', 'Trabajando en segundo plano', 'Modo visible en pausa', 'Reanudar modo visible', 'Sin enviar', 'Pendiente', 'Aplicado', 'Resultado desconocido', 'Ejecutar en segundo plano', 'Esta acción está disponible en segundo plano.'],
  id: ['Bekerja di layar', 'Bekerja di latar belakang', 'Mode terlihat dijeda', 'Lanjutkan mode terlihat', 'Belum dikirim', 'Tertunda', 'Diterapkan', 'Hasil tidak diketahui', 'Jalankan di latar belakang', 'Tindakan ini tersedia di latar belakang.'],
  de: ['Arbeitet auf dem Bildschirm', 'Arbeitet im Hintergrund', 'Sichtbare Ausführung pausiert', 'Sichtbare Ausführung fortsetzen', 'Nicht gesendet', 'Ausstehend', 'Angewendet', 'Ausgang unbekannt', 'Im Hintergrund ausführen', 'Diese Aktion ist im Hintergrund verfügbar.'],
  'zh-CN': ['正在屏幕上操作', '正在后台运行', '屏幕操作已暂停', '继续屏幕操作', '未发送', '待处理', '已应用', '结果未知', '在后台运行', '此操作可以在后台运行。'],
  'zh-TW': ['正在畫面上操作', '正在背景執行', '畫面操作已暫停', '繼續畫面操作', '未送出', '待處理', '已套用', '結果未知', '在背景執行', '這項操作可在背景執行。'],
  'pt-BR': ['Trabalhando na tela', 'Trabalhando em segundo plano', 'Modo visível pausado', 'Retomar modo visível', 'Não enviado', 'Pendente', 'Aplicado', 'Resultado desconhecido', 'Executar em segundo plano', 'Esta ação está disponível em segundo plano.'],
  ru: ['Работает на экране', 'Работает в фоне', 'Работа на экране приостановлена', 'Продолжить работу на экране', 'Не отправлено', 'Ожидает', 'Применено', 'Результат неизвестен', 'Выполнить в фоне', 'Это действие доступно в фоновом режиме.'],
  fa: ['در حال کار روی صفحه', 'در حال کار در پس‌زمینه', 'اجرای روی صفحه متوقف شده است', 'ادامهٔ اجرا روی صفحه', 'ارسال نشده', 'در انتظار', 'اعمال شد', 'نتیجه نامشخص', 'اجرا در پس‌زمینه', 'این اقدام در پس‌زمینه قابل اجراست.'],
  ar: ['يعمل على الشاشة', 'يعمل في الخلفية', 'توقف العمل على الشاشة مؤقتًا', 'استئناف العمل على الشاشة', 'لم يُرسل', 'قيد الانتظار', 'تم التطبيق', 'النتيجة غير معروفة', 'التشغيل في الخلفية', 'هذا الإجراء متاح في الخلفية.'],
  ja: ['画面上で操作中', 'バックグラウンドで実行中', '画面上の操作を一時停止中', '画面上の操作を再開', '未送信', '保留中', '適用済み', '結果不明', 'バックグラウンドで実行', 'この操作はバックグラウンドで実行できます。'],
  ko: ['화면에서 작업 중', '백그라운드에서 작업 중', '화면 작업 일시 중지됨', '화면 작업 재개', '전송 안 됨', '대기 중', '적용됨', '결과를 알 수 없음', '백그라운드에서 실행', '이 작업은 백그라운드에서 실행할 수 있습니다.'],
  pl: ['Praca na ekranie', 'Praca w tle', 'Wstrzymano pracę na ekranie', 'Wznów pracę na ekranie', 'Nie wysłano', 'Oczekuje', 'Zastosowano', 'Wynik nieznany', 'Uruchom w tle', 'Ta czynność jest dostępna w tle.'],
  hu: ['Munka a képernyőn', 'Munka a háttérben', 'A képernyőn végzett munka szünetel', 'Képernyőn végzett munka folytatása', 'Nincs elküldve', 'Függőben', 'Alkalmazva', 'Ismeretlen eredmény', 'Futtatás a háttérben', 'Ez a művelet a háttérben is elvégezhető.'],
  fr: ['Travail à l’écran en cours', 'Travail en arrière-plan en cours', 'Travail à l’écran en pause', 'Reprendre le travail à l’écran', 'Non envoyé', 'En attente', 'Appliqué', 'Résultat inconnu', 'Exécuter en arrière-plan', 'Cette action est disponible en arrière-plan.'],
  uk: ['Працює на екрані', 'Працює у фоновому режимі', 'Роботу на екрані призупинено', 'Продовжити роботу на екрані', 'Не надіслано', 'Очікується', 'Застосовано', 'Результат невідомий', 'Виконати у фоновому режимі', 'Ця дія доступна у фоновому режимі.'],
  tr: ['Ekranda çalışıyor', 'Arka planda çalışıyor', 'Ekrandaki çalışma duraklatıldı', 'Ekrandaki çalışmayı sürdür', 'Gönderilmedi', 'Beklemede', 'Uygulandı', 'Sonuç bilinmiyor', 'Arka planda çalıştır', 'Bu işlem arka planda yapılabilir.'],
  th: ['กำลังทำงานบนหน้าจอ', 'กำลังทำงานเบื้องหลัง', 'หยุดการทำงานบนหน้าจอชั่วคราว', 'ทำงานบนหน้าจอต่อ', 'ยังไม่ได้ส่ง', 'รอดำเนินการ', 'นำไปใช้แล้ว', 'ไม่ทราบผลลัพธ์', 'ทำงานเบื้องหลัง', 'การดำเนินการนี้ทำงานเบื้องหลังได้'],
  it: ['Operazione sullo schermo in corso', 'Operazione in secondo piano in corso', 'Operazione sullo schermo in pausa', 'Riprendi l’operazione sullo schermo', 'Non inviato', 'In attesa', 'Applicato', 'Esito sconosciuto', 'Esegui in secondo piano', 'Questa azione è disponibile in secondo piano.'],
  hi: ['स्क्रीन पर काम हो रहा है', 'बैकग्राउंड में काम हो रहा है', 'स्क्रीन पर काम रुका है', 'स्क्रीन पर काम फिर शुरू करें', 'नहीं भेजा गया', 'लंबित', 'लागू किया गया', 'नतीजा अज्ञात है', 'बैकग्राउंड में चलाएँ', 'यह कार्रवाई बैकग्राउंड में उपलब्ध है।'],
  ur: ['اسکرین پر کام ہو رہا ہے', 'پس منظر میں کام ہو رہا ہے', 'اسکرین پر کام رکا ہوا ہے', 'اسکرین پر کام جاری رکھیں', 'بھیجا نہیں گیا', 'زیر التوا', 'لاگو ہو گیا', 'نتیجہ نامعلوم ہے', 'پس منظر میں چلائیں', 'یہ کارروائی پس منظر میں دستیاب ہے۔'],
  bn: ['স্ক্রিনে কাজ চলছে', 'পটভূমিতে কাজ চলছে', 'স্ক্রিনে কাজ স্থগিত', 'স্ক্রিনে কাজ আবার শুরু করুন', 'পাঠানো হয়নি', 'অপেক্ষমাণ', 'প্রয়োগ করা হয়েছে', 'ফলাফল অজানা', 'পটভূমিতে চালান', 'এই কাজটি পটভূমিতে করা যায়।'],
} satisfies Record<Exclude<Locale, 'en'>, Copy<typeof keys>>;

export const watchDictionaries = Object.fromEntries(Object.entries(translations).map(([locale, copy]) =>
  [locale, Object.fromEntries(keys.map((key, index) => [key, copy[index]]))]));
