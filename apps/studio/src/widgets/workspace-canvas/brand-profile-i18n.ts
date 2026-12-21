import type { Locale } from '@open-marketing/contracts';

const keys = [
  'Brand colours',
  'Enter one colour per line. Start with its hex code, then say where to use it.',
  'Logo and colours',
  'Logo asset IDs',
  'Open Media to find the ID of a logo you uploaded. Enter one ID per line.',
  'Brand fonts',
  'Enter one font per line, with its family and use separated by |.',
] as const;

type Messages = readonly string[] & { readonly length: typeof keys.length };

const rows = {
  es: ['Colores de marca', 'Introduce un color por línea. Empieza por el código hexadecimal e indica dónde usarlo.', 'Logotipo y colores', 'IDs de recursos de logotipos', 'Abre Multimedia para encontrar el ID de un logotipo que hayas subido. Introduce un ID por línea.', 'Fuentes de marca', 'Introduce una fuente por línea. Separa su familia y su uso con el signo |.'],
  id: ['Warna merek', 'Masukkan satu warna per baris. Mulai dengan kode heksadesimal, lalu jelaskan penggunaannya.', 'Logo dan warna', 'ID aset logo', 'Buka Media untuk menemukan ID logo yang Anda unggah. Masukkan satu ID per baris.', 'Fon merek', 'Masukkan satu fon per baris. Pisahkan keluarga fon dan penggunaannya dengan tanda |.'],
  de: ['Markenfarben', 'Gib eine Farbe pro Zeile ein. Beginne mit dem Hex-Code und gib dann an, wo die Farbe eingesetzt wird.', 'Logo und Farben', 'Logo-Asset-IDs', 'Öffne Medien, um die ID eines hochgeladenen Logos zu finden. Gib eine ID pro Zeile ein.', 'Markenschriften', 'Gib eine Schrift pro Zeile ein. Trenne Schriftfamilie und Verwendungszweck mit |.'],
  'zh-CN': ['品牌颜色', '每行输入一种颜色。先输入十六进制色码，再说明用在哪里。', '标志和颜色', '标志素材 ID', '打开媒体，查找已上传的标志 ID。每行输入一个 ID。', '品牌字体', '每行输入一种字体，用 | 分隔字体系列和用途。'],
  'zh-TW': ['品牌色彩', '每行輸入一種顏色。先輸入十六進位色碼，再說明使用位置。', '標誌與色彩', '標誌素材 ID', '開啟媒體，找出已上傳的標誌 ID。每行輸入一個 ID。', '品牌字型', '每行輸入一種字型，用 | 分隔字型系列與用途。'],
  'pt-BR': ['Cores da marca', 'Insira uma cor por linha. Comece pelo código hexadecimal e indique onde usar a cor.', 'Logotipo e cores', 'IDs dos ativos de logotipo', 'Abra Mídia para encontrar o ID de um logotipo que você enviou. Insira um ID por linha.', 'Fontes da marca', 'Insira uma fonte por linha. Separe a família e o uso com |.'],
  ru: ['Цвета бренда', 'Укажите по одному цвету на строку. Сначала введите шестнадцатеричный код, затем укажите, где использовать цвет.', 'Логотип и цвета', 'Идентификаторы файлов логотипов', 'Откройте раздел «Медиа», чтобы найти идентификатор загруженного логотипа. Укажите по одному идентификатору на строку.', 'Шрифты бренда', 'Укажите по одному шрифту на строку. Разделите семейство и назначение символом |.'],
  fa: ['رنگ‌های برند', 'در هر خط یک رنگ وارد کنید. ابتدا کد هگز آن را بنویسید و سپس محل استفاده را مشخص کنید.', 'نشان و رنگ‌ها', 'شناسه‌های فایل نشان', 'بخش رسانه را باز کنید تا شناسهٔ نشان بارگذاری‌شده را پیدا کنید. در هر خط یک شناسه وارد کنید.', 'قلم‌های برند', 'در هر خط یک قلم وارد کنید. نام خانواده و کاربرد آن را با | جدا کنید.'],
  ar: ['ألوان العلامة التجارية', 'أدخل لونًا واحدًا في كل سطر. ابدأ بالرمز السداسي عشري، ثم حدد موضع استخدام اللون.', 'الشعار والألوان', 'معرّفات ملفات الشعارات', 'افتح الوسائط للعثور على معرّف شعار رفعته. أدخل معرّفًا واحدًا في كل سطر.', 'خطوط العلامة التجارية', 'أدخل خطًا واحدًا في كل سطر. افصل عائلة الخط عن استخدامه بالرمز |.'],
  ja: ['ブランドカラー', '1行に1色を入力してください。16進数のカラーコードを先に入力し、続けて使用箇所を記入します。', 'ロゴと色', 'ロゴ素材のID', 'メディアを開いて、アップロードしたロゴのIDを確認します。1行に1つのIDを入力してください。', 'ブランドフォント', '1行に1つのフォントを入力し、フォントファミリーと用途を | で区切ってください。'],
  ko: ['브랜드 색상', '한 줄에 색상 하나를 입력하세요. 16진수 색상 코드부터 적고 사용 위치를 적으세요.', '로고 및 색상', '로고 에셋 ID', '미디어를 열어 업로드한 로고의 ID를 찾으세요. 한 줄에 ID 하나를 입력하세요.', '브랜드 글꼴', '한 줄에 글꼴을 하나씩 입력하세요. 글꼴 모음과 용도를 | 기호로 구분하세요.'],
  pl: ['Kolory marki', 'Wpisz po jednym kolorze w każdym wierszu. Zacznij od kodu szesnastkowego, a potem podaj miejsce użycia.', 'Logo i kolory', 'Identyfikatory plików logo', 'Otwórz Multimedia, aby znaleźć identyfikator przesłanego logo. Wpisz po jednym identyfikatorze w każdym wierszu.', 'Kroje pisma marki', 'Wpisz po jednym kroju pisma w każdym wierszu. Oddziel rodzinę kroju i zastosowanie znakiem |.'],
  hu: ['Márkaszínek', 'Soronként egy színt adjon meg. Kezdje a hexadecimális kóddal, majd írja le, hol használja a színt.', 'Logó és színek', 'Logófájlok azonosítói', 'A feltöltött logó azonosítóját a Média részen találja. Soronként egy azonosítót adjon meg.', 'Márkabetűtípusok', 'Soronként egy betűtípust adj meg. A betűcsaládot és a felhasználást a | jellel válaszd el.'],
  fr: ['Couleurs de la marque', 'Saisissez une couleur par ligne. Commencez par le code hexadécimal, puis indiquez où l’utiliser.', 'Logo et couleurs', 'Identifiants des fichiers de logo', 'Ouvrez Médias pour trouver l’identifiant d’un logo importé. Saisissez un identifiant par ligne.', 'Polices de la marque', 'Saisissez une police par ligne. Séparez sa famille et son usage par le signe |.'],
  uk: ['Кольори бренду', 'Введіть по одному кольору в рядку. Спочатку введіть шістнадцятковий код, а потім вкажіть, де використовувати колір.', 'Логотип і кольори', 'Ідентифікатори файлів логотипів', 'Відкрийте розділ «Медіа», щоб знайти ідентифікатор завантаженого логотипа. Введіть по одному ідентифікатору в рядку.', 'Шрифти бренду', 'Введіть по одному шрифту на рядок. Розділіть сімейство та призначення символом |.'],
  tr: ['Marka renkleri', 'Her satıra bir renk girin. Önce onaltılık kodunu, ardından nerede kullanılacağını yazın.', 'Logo ve renkler', 'Logo varlığı kimlikleri', 'Yüklediğiniz logonun kimliğini bulmak için Medya’yı açın. Her satıra bir kimlik girin.', 'Marka yazı tipleri', 'Her satıra bir yazı tipi girin. Aileyi ve kullanım amacını | işaretiyle ayırın.'],
  th: ['สีของแบรนด์', 'ป้อนสีหนึ่งสีต่อบรรทัด เริ่มด้วยรหัสฐานสิบหก แล้วระบุว่าจะใช้สีนั้นที่ใด', 'โลโก้และสี', 'รหัสไฟล์โลโก้', 'เปิดสื่อเพื่อค้นหารหัสของโลโก้ที่คุณอัปโหลด ป้อนหนึ่งรหัสต่อบรรทัด', 'แบบอักษรของแบรนด์', 'ป้อนแบบอักษรหนึ่งแบบต่อบรรทัด โดยใช้ | คั่นระหว่างตระกูลแบบอักษรกับการใช้งาน'],
  it: ['Colori del brand', 'Inserisci un colore per riga. Inizia dal codice esadecimale, poi indica dove usare il colore.', 'Logo e colori', 'ID delle risorse logo', 'Apri Media per trovare l’ID di un logo caricato. Inserisci un ID per riga.', 'Caratteri del marchio', 'Inserisci un carattere per riga. Separa la famiglia e l’uso con il segno |.'],
  hi: ['ब्रैंड के रंग', 'हर पंक्ति में एक रंग डालें। पहले उसका हेक्स कोड लिखें, फिर बताएँ कि उसे कहाँ इस्तेमाल करना है।', 'लोगो और रंग', 'लोगो एसेट आईडी', 'अपलोड किए गए लोगो की आईडी ढूँढने के लिए मीडिया खोलें। हर पंक्ति में एक आईडी डालें।', 'ब्रैंड के फ़ॉन्ट', 'हर पंक्ति में एक फ़ॉन्ट डालें। उसकी फ़ैमिली और इस्तेमाल को | से अलग करें।'],
  ur: ['برانڈ کے رنگ', 'ہر سطر میں ایک رنگ درج کریں۔ پہلے اس کا ہیکس کوڈ لکھیں، پھر بتائیں کہ اسے کہاں استعمال کرنا ہے۔', 'لوگو اور رنگ', 'لوگو اثاثوں کی آئی ڈیز', 'اپنے اپ لوڈ کردہ لوگو کی آئی ڈی تلاش کرنے کے لیے میڈیا کھولیں۔ ہر سطر میں ایک آئی ڈی درج کریں۔', 'برانڈ کے فونٹس', 'ہر سطر میں ایک فونٹ درج کریں۔ فونٹ کے خاندان اور استعمال کو | سے الگ کریں۔'],
  bn: ['ব্র্যান্ডের রং', 'প্রতি লাইনে একটি রং লিখুন। প্রথমে হেক্স কোড লিখুন, তারপর কোথায় ব্যবহার করতে হবে তা জানান।', 'লোগো ও রং', 'লোগো অ্যাসেটের আইডি', 'আপলোড করা লোগোর আইডি খুঁজতে মিডিয়া খুলুন। প্রতি লাইনে একটি আইডি লিখুন।', 'ব্র্যান্ডের ফন্ট', 'প্রতি লাইনে একটি ফন্ট লিখুন। ফন্টের পরিবার ও ব্যবহার | দিয়ে আলাদা করুন।'],
} as const satisfies Record<Exclude<Locale, 'en'>, Messages>;

export const brandProfileI18n: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(rows).map(([locale, messages]) => [locale, Object.fromEntries(keys.map((key, index) => [key, messages[index]]))]),
);
