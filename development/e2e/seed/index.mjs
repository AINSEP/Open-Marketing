/** Fills the fixture app through its own local API, for jobs that need screens with data in them. */
import { kit } from './kit.mjs';
import { decks, documents, media, pdfs, spreadsheets } from './library.mjs';
import { brand, conversations, leads, memory } from './people.mjs';
import { campaigns, forms, messages, planner, reports } from './work.mjs';

/** Surfaces the local API cannot fill; they are photographed empty and must not count as checked. */
const unreachable = ['chat transcripts and drawn cards', 'approval cards', 'active, finished or failed campaigns',
  'campaign results', 'alerts', 'jobs', 'connections and signed-in accounts', 'inbox messages',
  'public form responses', 'trashed items', 'observability rows (only what browsing records)'];

async function section(cannot, name, work) {
  try { return await work(); }
  catch (error) { cannot.push(name + ': ' + error.message.split('\n')[0].slice(0, 300)); return undefined; }
}

export async function seed({ api }) {
  const tools = kit({ api });
  const ids = {};
  for (const [key, work] of [['media', media], ['doc', documents], ['sheet', spreadsheets], ['deck', decks], ['pdf', pdfs],
    ['campaign', campaigns]]) ids[key] = await section(tools.cannot, key, () => work(tools));
  for (const work of [brand, leads, conversations, memory, messages, reports, forms, planner]) {
    await section(tools.cannot, work.name, () => work(tools));
  }
  return { ids, cannot: [...tools.cannot, ...unreachable.map(name => 'not seeded: ' + name)] };
}
