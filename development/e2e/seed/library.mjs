/** Files: media images, documents, sheets, decks and PDFs. */
import { formPdf } from '../office-fixture.mjs';
import { amount, body, longText, person, title, when } from './data.mjs';
import { png } from './png.mjs';

const shapes = [[1600, 100], [100, 1600], [1, 1], [2400, 1600], [64, 64], [800, 800], [1080, 1920]];

export async function media({ api, many }) {
  await many('media images', 34, async i => {
    const [width, height] = shapes[i % shapes.length];
    return api({ path: '/api/media/upload', body: { filename: (i === 0 ? title(0, 100) : 'shot-' + i) + '.png',
      ...(i % 4 ? { alt: title(i, 120) } : {}), dataBase64: png({ width, height, tone: i }).toString('base64') } });
  });
  const listed = await api({ path: '/api/media' });
  return listed.items?.[0]?.id;
}

export async function documents({ tool, many }) {
  const made = await many('documents', 32, i => tool('om_doc_create', { title: title(i, 120),
    markdown: '# ' + title(i, 120) + '\n\n' + (i === 0 ? longText : body(i)) }));
  return made[0]?.id;
}

const tableRows = () => [['Channel', 'Spend (USD)', 'Orders', 'Owner', 'Date'],
  ...Array.from({ length: 36 }, (_, i) => [title(i, 120), amount(i) ?? '', i % 7, person(i), when(i).toISOString().slice(0, 10)])];

export async function spreadsheets({ tool, many }) {
  const made = await many('spreadsheets', 32, i => tool('om_sheet_create', { title: title(i, 120) }));
  await many('spreadsheet cells', Math.min(made.length, 3), i => tool('om_sheet_write_cells', { id: made[i].id,
    revision: made[i].revision, patch: { op: 'sheet.set_range', range: 'A1:E37', values: tableRows() } }));
  return made[0]?.id;
}

const slide = i => ({ title: title(i, 120), layout: 'bullets', notes: i === 0 ? longText : '', bullets: [title(i, 120), body(1), body(2)] });

export async function decks({ tool, many }) {
  const made = await many('slide decks', 30, i => tool('om_deck_create', { title: title(i, 120),
    slides: Array.from({ length: i === 0 ? 12 : 2 }, (_, n) => slide(i + n)) }));
  return made[0]?.id;
}

export async function pdfs({ api, many }) {
  const bytes = formPdf();
  const made = await many('PDF files', 30, i => api({
    path: '/api/attachments?name=' + encodeURIComponent((i === 0 ? title(0, 100) : 'agreement ' + i) + '.pdf'),
    body: Buffer.concat([Buffer.from(bytes), Buffer.from('\n% copy ' + i + '\n')]) }));
  return made[0]?.path;
}
