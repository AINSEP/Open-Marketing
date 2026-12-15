import type { Locale } from '@open-marketing/contracts';

const copy = {
  en: ['Playground', 'Explore your marketing data with charts and tables.', 'Playground canvas', 'Ask the assistant to draw a chart or table. It will appear here.', 'Remove from canvas', 'Open the assistant', 'Clear canvas'],
  es: ['Zona de pruebas', 'Explora tus datos de marketing con gráficos y tablas.', 'Lienzo de la zona de pruebas', 'Pide al asistente un gráfico o una tabla. Aparecerá aquí.', 'Quitar del lienzo', 'Abrir el asistente', 'Borrar lienzo'],
  id: ['Area percobaan', 'Jelajahi data pemasaran dengan grafik dan tabel.', 'Kanvas percobaan', 'Minta asisten membuat grafik atau tabel. Hasilnya akan muncul di sini.', 'Hapus dari kanvas', 'Buka asisten', 'Hapus kanvas'],
  de: ['Spielplatz', 'Erkunde deine Marketingdaten mit Diagrammen und Tabellen.', 'Spielplatz-Arbeitsfläche', 'Bitte den Assistenten um ein Diagramm oder eine Tabelle. Das Ergebnis erscheint hier.', 'Von der Arbeitsfläche entfernen', 'Assistenten öffnen', 'Arbeitsfläche leeren'],
  'zh-CN': ['实验场', '用图表和表格探索你的营销数据。', '实验场画布', '请助手绘制图表或表格，结果将显示在这里。', '从画布移除', '打开助手', '清空画布'],
  'zh-TW': ['遊樂場', '用圖表和表格探索你的行銷資料。', '遊樂場畫布', '請助理繪製圖表或表格，結果會顯示在這裡。', '從畫布移除', '開啟助理', '清空畫布'],
  'pt-BR': ['Área de testes', 'Explore seus dados de marketing com gráficos e tabelas.', 'Tela da área de testes', 'Peça ao assistente um gráfico ou uma tabela. O resultado aparecerá aqui.', 'Remover da tela', 'Abrir o assistente', 'Limpar tela'],
  ru: ['Площадка', 'Изучайте маркетинговые данные с помощью графиков и таблиц.', 'Холст площадки', 'Попросите ассистента построить график или таблицу. Результат появится здесь.', 'Убрать с холста', 'Открыть помощника', 'Очистить холст'],
  fa: ['محیط آزمایشی', 'داده‌های بازاریابی را با نمودارها و جدول‌ها بررسی کنید.', 'بوم محیط آزمایشی', 'از دستیار بخواهید نمودار یا جدول بسازد. نتیجه اینجا نمایش داده می‌شود.', 'حذف از بوم', 'باز کردن دستیار', 'پاک کردن بوم'],
  ar: ['مساحة التجربة', 'استكشف بيانات التسويق باستخدام الرسوم البيانية والجداول.', 'لوحة مساحة التجربة', 'اطلب من المساعد رسم مخطط أو جدول. ستظهر النتيجة هنا.', 'إزالة من اللوحة', 'فتح المساعد', 'مسح اللوحة'],
  ja: ['プレイグラウンド', 'グラフや表でマーケティングデータを詳しく見られます。', 'プレイグラウンドのキャンバス', 'アシスタントにグラフや表の作成を頼むと、ここに表示されます。', 'キャンバスから削除', 'アシスタントを開く', 'キャンバスをクリア'],
  ko: ['플레이그라운드', '차트와 표로 마케팅 데이터를 살펴보세요.', '플레이그라운드 캔버스', '도우미에게 차트나 표를 요청하면 여기에 표시됩니다.', '캔버스에서 제거', '어시스턴트 열기', '캔버스 비우기'],
  pl: ['Plac zabaw', 'Przeglądaj dane marketingowe na wykresach i w tabelach.', 'Obszar roboczy placu zabaw', 'Poproś asystenta o wykres lub tabelę. Wynik pojawi się tutaj.', 'Usuń z obszaru roboczego', 'Otwórz asystenta', 'Wyczyść obszar roboczy'],
  hu: ['Játszótér', 'Fedezd fel marketingadataidat diagramokon és táblázatokban.', 'Játszótér vászna', 'Kérj az asszisztenstől egy diagramot vagy táblázatot. Itt fog megjelenni.', 'Eltávolítás a vászonról', 'Asszisztens megnyitása', 'Vászon törlése'],
  fr: ['Aire de jeu', 'Explorez vos données marketing avec des graphiques et des tableaux.', 'Canevas de l’aire de jeu', 'Demandez un graphique ou un tableau à l’assistant. Il apparaîtra ici.', 'Retirer du canevas', 'Ouvrir l’assistant', 'Effacer le canevas'],
  uk: ['Майданчик', 'Досліджуйте маркетингові дані за допомогою діаграм і таблиць.', 'Полотно майданчика', 'Попросіть асистента створити діаграму або таблицю. Результат з’явиться тут.', 'Вилучити з полотна', 'Відкрити помічника', 'Очистити полотно'],
  tr: ['Deneme alanı', 'Pazarlama verilerinizi grafik ve tablolarla inceleyin.', 'Deneme alanı tuvali', 'Asistandan bir grafik veya tablo isteyin. Sonuç burada görünür.', 'Tuvalden kaldır', 'Asistanı aç', 'Tuvali temizle'],
  th: ['พื้นที่ทดลอง', 'สำรวจข้อมูลการตลาดด้วยแผนภูมิและตาราง', 'ผืนผ้าใบพื้นที่ทดลอง', 'ขอให้ผู้ช่วยสร้างแผนภูมิหรือตาราง ผลลัพธ์จะปรากฏที่นี่', 'นำออกจากผืนผ้าใบ', 'เปิดผู้ช่วย', 'ล้างผืนผ้าใบ'],
  it: ['Area di prova', 'Esplora i dati di marketing con grafici e tabelle.', 'Area di disegno', 'Chiedi all’assistente un grafico o una tabella. Il risultato apparirà qui.', 'Rimuovi dall’area di disegno', 'Apri l’assistente', 'Svuota area di disegno'],
  hi: ['परीक्षण क्षेत्र', 'चार्ट और तालिकाओं में अपना मार्केटिंग डेटा देखें।', 'परीक्षण क्षेत्र का कैनवास', 'सहायक से चार्ट या तालिका बनाने को कहें। नतीजा यहाँ दिखेगा।', 'कैनवास से हटाएँ', 'सहायक खोलें', 'कैनवास साफ़ करें'],
  ur: ['تجرباتی جگہ', 'چارٹ اور جدولوں کی مدد سے اپنا مارکیٹنگ ڈیٹا دیکھیں۔', 'تجرباتی جگہ کا کینوس', 'معاون سے چارٹ یا جدول بنانے کو کہیں۔ نتیجہ یہاں نظر آئے گا۔', 'کینوس سے ہٹائیں', 'معاون کھولیں', 'کینوس صاف کریں'],
  bn: ['পরীক্ষার ক্ষেত্র', 'চার্ট ও টেবিলে আপনার মার্কেটিং ডেটা দেখুন।', 'পরীক্ষার ক্ষেত্রের ক্যানভাস', 'সহকারীকে একটি চার্ট বা টেবিল আঁকতে বলুন। ফলাফল এখানে দেখা যাবে।', 'ক্যানভাস থেকে সরান', 'সহকারী খুলুন', 'ক্যানভাস পরিষ্কার করুন'],
} satisfies Record<Locale, readonly [string, string, string, string, string, string, string]>;

export const playgroundI18n = Object.fromEntries(Object.entries(copy).map(([code, labels]) =>
  [code, Object.fromEntries(copy.en.map((key, index) => [key, labels[index]]))]));
