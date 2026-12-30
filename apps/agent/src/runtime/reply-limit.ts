import type { Locale } from '@open-marketing/contracts';

export const replyCharacterLimit = 65_536;

/** Ends a reply the model stopped at its own output limit. */
export const outputLimitNotice = "\n\nThis reply was cut off because it reached the model's output limit. Ask me to continue.";
export const toolStepLimitReason = 'max_tool_turns';
export const toolStepLimitNotice = 'The assistant reached its tool-step limit. Ask it to continue.';

const truncatedReply: Record<Locale, string> = {
 en: 'This reply was cut off because it reached the 65,536-character limit.',
 es: 'Esta respuesta se cortó porque alcanzó el límite de 65.536 caracteres.',
 id: 'Balasan ini dipotong karena mencapai batas 65.536 karakter.',
 de: 'Diese Antwort wurde gekürzt, weil sie das Limit von 65.536 Zeichen erreicht hat.',
 'zh-CN': '此回复已达到 65,536 字符的上限，因此已截断。',
 'zh-TW': '此回覆已達 65,536 字元的上限，因此已截斷。',
 'pt-BR': 'Esta resposta foi cortada porque atingiu o limite de 65.536 caracteres.',
 ru: 'Ответ был обрезан, потому что достиг предела в 65 536 символов.',
 fa: 'این پاسخ به دلیل رسیدن به محدودیت ۶۵٬۵۳۶ نویسه کوتاه شد.',
 ar: 'اقتُطع هذا الرد لأنه بلغ الحد الأقصى البالغ 65,536 حرفًا.',
 ja: 'この回答は65,536文字の上限に達したため、途中で打ち切られました。',
 ko: '이 답변은 65,536자 제한에 도달하여 잘렸습니다.',
 pl: 'Ta odpowiedź została skrócona, ponieważ osiągnęła limit 65 536 znaków.',
 hu: 'A válasz rövidítve lett, mert elérte a 65 536 karakteres korlátot.',
 fr: 'Cette réponse a été coupée, car elle a atteint la limite de 65 536 caractères.',
 uk: 'Цю відповідь скорочено, оскільки вона досягла обмеження у 65 536 символів.',
 tr: 'Bu yanıt 65.536 karakter sınırına ulaştığı için kesildi.',
 th: 'คำตอบนี้ถูกตัดเนื่องจากมีความยาวถึงขีดจำกัด 65,536 อักขระ',
 it: 'Questa risposta è stata troncata perché ha raggiunto il limite di 65.536 caratteri.',
 hi: 'यह जवाब 65,536 वर्णों की सीमा तक पहुँचने के कारण काट दिया गया।',
 ur: 'یہ جواب 65,536 حروف کی حد تک پہنچنے کی وجہ سے مختصر کر دیا گیا ہے۔',
 bn: '৬৫,৫৩৬ অক্ষরের সীমায় পৌঁছানোর কারণে এই উত্তরটি কেটে দেওয়া হয়েছে।',
};

/** Hold only the suffix that may be needed for the notice. Exactly fitting replies stay intact. */
export function createReplyLimit({ locale = 'en' }: { locale?: Locale }) {
 const notice = '\n\n' + truncatedReply[locale];
 let sent = 0;
 let suffix = '';
 let truncated = false;

 return {
  push({ text }: { text: string }): string {
   if (truncated || !text) return '';
   const combined = suffix + text;
   const exceeded = sent + combined.length > replyCharacterLimit;
   const available = replyCharacterLimit - notice.length - sent;
   const prefix = combined.slice(0, available).replace(/[\uD800-\uDBFF]$/u, '');
   sent += prefix.length;
   suffix = exceeded ? '' : combined.slice(prefix.length);
   truncated = exceeded;
   return exceeded ? prefix + notice : prefix;
  },
  flush(): string {
   const text = suffix;
   suffix = '';
   return text;
  },
  truncated: () => truncated,
 };
}
