/** Made-up data for a makeup brand and a video app. No real people or companies; addresses at example.com. */
export const longName = 'SupercalifragilisticBlushPaletteAndVideoEditorSpringCollectionLimitedEditionBundleForCreatorsWhoNeverUseSpaces'
  .padEnd(120, 'X').slice(0, 120);
export const longText = Array.from({ length: 12 }, (_, i) =>
  'Paragraph ' + (i + 1) + '. Lumen Beauty launches Glow Drops while Clipkit ships a faster timeline, and this line is long on purpose so that wrapping, clipping and scrolling all get exercised.').join('\n\n');
export const arabic = 'إطلاق مجموعة الربيع من مستحضرات التجميل';
export const japanese = '春の新作リップと動画編集アプリのお知らせ';

const first = ['Ada', 'Bilal', 'Chiara', 'Dmitri', 'Esra', 'Femi', 'Greta', 'Hiro', 'Ines', 'Jonas'];
const last = ['Example', 'Sample', 'Demo', 'Testwell', 'Placeholder'];
const topics = ['Glow Drops launch', 'Clipkit onboarding', 'Creator program', 'Velvet lip tint', 'Holiday bundle',
  'Spring lookbook', 'Template pack', 'Refill reminder', 'Shade finder', 'Caption studio'];

export const person = ({ i }) => first[i % first.length] + ' ' + last[Math.floor(i / first.length) % last.length];
export const email = ({ i }) => 'person' + i + '@example.com';
/** The first four titles are the awkward ones; the rest are ordinary and numbered. */
export function title({ i, max = 200 }) {
  const odd = [longName, arabic, japanese, 'A'];
  return (odd[i] ?? topics[i % topics.length] + ' ' + (i + 1)).slice(0, max);
}
export const body = ({ i }) => (i === 0 ? longText : i === 1 ? arabic : i === 2 ? japanese : topics[i % topics.length] + ': notes for review.');
/** Month offsets spread rows over several months before and after today. */
export const when = ({ i, direction = -1 }) => new Date(Date.now() + direction * ((i % 6) * 31 + (i % 27) + 1) * 86_400_000);
/** Zero, missing and very large values for tables and charts. */
export const amount = ({ i }) => [0, null, 1, 12.5, 999_999_999][i % 5];
