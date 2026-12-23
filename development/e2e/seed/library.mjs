/** Files: media images, documents, sheets, decks and PDFs. */
import { formPdf } from '../office-fixture.mjs';
import { amount, body, longText, person, title, when } from './data.mjs';
import { png } from './png.mjs';

const shapes = [[1600, 100], [100, 1600], [1, 1], [2400, 1600], [64, 64], [800, 800], [1080, 1920]];

export async function media({ api, many }) {
  await many({ label: 'media images', count: 34, work: async ({ i }) => {
    const [width, height] = shapes[i % shapes.length];
    return api({ path: '/api/media/upload', body: { filename: (i === 0 ? title({ i: 0, max: 100 }) : 'shot-' + i) + '.png',
      ...(i % 4 ? { alt: title({ i, max: 120 }) } : {}), dataBase64: png({ width, height, tone: i }).toString('base64') } });
  } });
  const listed = await api({ path: '/api/media' });
  return listed.items?.[0]?.id;
}

export async function documents({ tool, many }) {
  const made = await many({ label: 'documents', count: 32, work: ({ i }) => tool({ name: 'om_doc_create', input: { title: title({ i, max: 120 }),
    markdown: '# ' + title({ i, max: 120 }) + '\n\n' + (i === 0 ? longText : body({ i })) } }) });
  return made[0]?.id;
}

const tableRows = () => [['Channel', 'Spend (USD)', 'Orders', 'Owner', 'Date'],
  ...Array.from({ length: 36 }, (_, i) => [title({ i, max: 120 }), amount({ i }) ?? '', i % 7, person({ i }), when({ i }).toISOString().slice(0, 10)])];

export async function spreadsheets({ tool, many }) {
  const made = await many({ label: 'spreadsheets', count: 32, work: ({ i }) => tool({ name: 'om_sheet_create', input: { title: title({ i, max: 120 }) } }) });
  await many({ label: 'spreadsheet cells', count: Math.min(made.length, 3), work: ({ i }) => tool({ name: 'om_sheet_write_cells', input: { id: made[i].id,
    revision: made[i].revision, patch: { op: 'sheet.set_range', range: 'A1:E37', values: tableRows() } } }) });
  return made[0]?.id;
}

const slide = ({ i }) => ({ title: title({ i, max: 120 }), layout: 'bullets', notes: i === 0 ? longText : '', bullets: [title({ i, max: 120 }), body({ i: 1 }), body({ i: 2 })] });

export async function decks({ tool, many }) {
  const made = await many({ label: 'slide decks', count: 30, work: ({ i }) => tool({ name: 'om_deck_create', input: { title: title({ i, max: 120 }),
    slides: Array.from({ length: i === 0 ? 12 : 2 }, (_, n) => slide({ i: i + n })) } }) });
  return made[0]?.id;
}

export async function pdfs({ api, many }) {
  const bytes = formPdf();
  const made = await many({ label: 'PDF files', count: 30, work: ({ i }) => api({
    path: '/api/attachments?name=' + encodeURIComponent((i === 0 ? title({ i: 0, max: 100 }) : 'agreement ' + i) + '.pdf'),
    body: Buffer.concat([Buffer.from(bytes), Buffer.from('\n% copy ' + i + '\n')]) }) });
  return made[0]?.path;
}
