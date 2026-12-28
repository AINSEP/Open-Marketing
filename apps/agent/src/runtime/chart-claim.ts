/** A model can say it drew a chart without calling a chart tool. These pure rules tell such a claim from an
 * ordinary mention, and a tool result that drew a chart from one that did not. Claims are read in English only.
 */
import { z } from 'zod';
import type { Locale } from '@open-marketing/contracts';

const noun = String.raw`(?:charts?|graphs?|plots?|heatmaps?|histograms?)\b`;
/** Up to four words between a verb or article and the noun: "a bar chart", "the results in a combo chart". */
const words = String.raw`(?:[\w'’-]+\s+){0,5}?`;
const claims = [
 // "I've drawn a bar chart", "I plotted the results in a combo chart"
 String.raw`\bI(?:['’]ve| have)?\s+(?:(?:just|now|also)\s+)?(?:drawn|drew|created|added|rendered|plotted|generated|built|made|put|placed|displayed)\s+${words}${noun}`,
 String.raw`\bI(?:['’]ve| have)?\s+(?:(?:just|now|also)\s+)?(?:charted|graphed)\b`,
 // "Here's a pie chart"
 String.raw`\bhere(?:['’]s| is| are)\s+(?:the|a|an|your|both)\s+${words}${noun}`,
 String.raw`\b${noun}\s+below\b`,
 // "The chart has been added", "Your heatmap is now on the Playground"
 String.raw`\b${noun}\s+(?:has been|have been|is now|are now)\s+(?:(?:drawn|created|added|rendered|generated|displayed|visible|shown)\b|on the (?:Playground|canvas)\b|inline\b)`,
 String.raw`^\W*${noun}\s+(?:drawn|created|added|rendered)\b`,
].map(pattern => new RegExp(pattern, 'iu'));

/** A negation, offer, plan, condition or question is talk about a chart, not a claim that one is there. */
const hedged = /\b(?:not|never|no|can|cannot|could|would|will|shall|should|may|might|if|once|when|want|let me|to see|unable|failed)\b|n['’]t\b|['’]ll\b|\?$/iu;

/** Code, quoted lines and quoted words are not the reply's own statements. */
function statements({ text }: { text: string }): string[] {
 const own = text.replace(/```[\s\S]*?(?:```|$)/gu, ' ').replace(/^\s*>.*$/gmu, ' ').replace(/`[^`\n]*`|"[^"\n]*"|“[^”\n]*”/gu, ' ');
 return own.split(/(?<=[.!?])\s+|\n+/u).map(sentence => sentence.replaceAll('*', '').trim()).filter(Boolean);
}

export function claimsChart({ text }: { text: string }): boolean {
 return statements({ text }).some(sentence => !hedged.test(sentence) && claims.some(claim => claim.test(sentence)));
}

/** An image, a Mermaid diagram or a text bar chart is a chart the reply shows by itself. */
export function showsOwnChart({ text }: { text: string }): boolean {
 return /!\[[^\]\n]*\]\([^)\n]+\)|```mermaid\b|[▁▂▃▄▅▆▇█]{2,}/u.test(text);
}

const chartTools = new Set(['assistant_render_ui', 'assistant_chart_surface']);
const chartReceipt = z.object({ status: z.string().optional(), charts: z.array(z.object({ renderer: z.string().optional() })).optional() });
/** Looking a chart up, or reading guidance about charts, draws nothing. */
const readsOnly = /^(?:search|describe|list|read|site_guide|addon_agent_plugin_)|_(?:search|describe|list|read|get|query)(?:_|$)/u;

/** Whether a completed tool call put a chart in front of the person. A pending render counts, since its outcome is unknown. */
export function toolDrewChart({ name, input, output }: { name: string; input: unknown; output: unknown }): boolean {
 if (!chartTools.has(name)) return !readsOnly.test(name) && /chart/iu.test(JSON.stringify(input) ?? '');
 const receipt = chartReceipt.safeParse(output).data;
 return receipt?.status === 'sent' || Boolean(receipt?.charts?.some(chart => chart.renderer !== 'table fallback'));
}

const noChart: Record<Locale, string> = {
 en: 'No chart was drawn in this reply. Ask me to draw it again.',
 es: 'En esta respuesta no se dibujó ningún gráfico. Pídeme que lo dibuje de nuevo.',
 id: 'Tidak ada grafik yang digambar dalam balasan ini. Minta saya menggambarnya lagi.',
 de: 'In dieser Antwort wurde kein Diagramm gezeichnet. Bitte mich, es erneut zu zeichnen.',
 'zh-CN': '此回复中没有绘制任何图表。请让我重新绘制。',
 'zh-TW': '此回覆中沒有繪製任何圖表。請要求我重新繪製。',
 'pt-BR': 'Nenhum gráfico foi desenhado nesta resposta. Peça para eu desenhar novamente.',
 ru: 'В этом ответе диаграмма не построена. Попросите меня построить её ещё раз.',
 fa: 'در این پاسخ هیچ نموداری رسم نشد. از من بخواهید دوباره رسمش کنم.',
 ar: 'لم يُرسم أي مخطط في هذا الرد. اطلب مني رسمه مرة أخرى.',
 ja: 'この回答ではグラフは描画されていません。もう一度描くよう依頼してください。',
 ko: '이 답변에서는 차트가 그려지지 않았습니다. 다시 그려 달라고 요청해 주세요.',
 pl: 'W tej odpowiedzi nie narysowano żadnego wykresu. Poproś mnie, abym narysował go ponownie.',
 hu: 'Ebben a válaszban nem készült diagram. Kérd meg, hogy rajzoljam meg újra.',
 fr: 'Aucun graphique n’a été dessiné dans cette réponse. Demandez-moi de le dessiner à nouveau.',
 uk: 'У цій відповіді діаграму не побудовано. Попросіть мене побудувати її ще раз.',
 tr: 'Bu yanıtta hiçbir grafik çizilmedi. Yeniden çizmemi isteyin.',
 th: 'คำตอบนี้ไม่ได้วาดแผนภูมิ ขอให้ฉันวาดอีกครั้งได้',
 it: 'In questa risposta non è stato disegnato alcun grafico. Chiedimi di disegnarlo di nuovo.',
 hi: 'इस जवाब में कोई चार्ट नहीं बनाया गया। मुझसे इसे दोबारा बनाने को कहें।',
 ur: 'اس جواب میں کوئی چارٹ نہیں بنایا گیا۔ مجھ سے اسے دوبارہ بنانے کو کہیں۔',
 bn: 'এই উত্তরে কোনো চার্ট আঁকা হয়নি। আমাকে আবার আঁকতে বলুন।',
};

/** The line added under a reply whose chart claim no tool backs; absent when the reply needs none. */
export function missingChartNotice({ text, drew, locale = 'en' }: { text: string; drew: boolean; locale?: Locale }): string | undefined {
 if (drew || showsOwnChart({ text }) || !claimsChart({ text })) return undefined;
 return '\n\n' + noChart[locale];
}
