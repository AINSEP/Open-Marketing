/** Fills the fixture app through its own local API, for jobs that need screens with data in them. */
import { chat } from './chat.mjs';
import { kit } from './kit.mjs';
import { decks, documents, media, pdfs, spreadsheets } from './library.mjs';
import { brand, conversations, leads, memory } from './people.mjs';
import { jobs, trash } from './status.mjs';
import { campaigns, forms, messages, planner, reports } from './work.mjs';

/** Surfaces the local API cannot fill; they are photographed empty and must not count as checked. */
const unreachable = ['form and media cards in chat', 'active, finished or failed campaigns',
  'campaign results', 'alerts', 'connections and signed-in accounts', 'inbox messages',
  'public form responses', 'observability rows (only what browsing records)'];

async function section({ cannot, name, work }) {
  try { return await work(); }
  catch (error) { cannot.push(name + ': ' + error.message.split('\n')[0].slice(0, 300)); return undefined; }
}

/** `times` multiplies the long lists (30 rows or more) for jobs that need a full app, such as the speed test. */
export async function seed({ api, ctx, times = 1 }) {
  const base = kit({ api });
  const many = ({ label, count, work }) => base.many({ label, count: count >= 30 ? count * times : count, work });
  const tools = { ...base, many, ctx };
  const ids = {};
  for (const [key, work] of [['media', media], ['doc', documents], ['sheet', spreadsheets], ['deck', decks], ['pdf', pdfs],
    ['campaign', campaigns]]) ids[key] = await section({ cannot: tools.cannot, name: key, work: () => work(tools) });
  for (const work of [brand, leads, conversations, memory, messages, reports, forms, planner, jobs, trash, chat]) {
    await section({ cannot: tools.cannot, name: work.name, work: () => work(tools) });
  }
  return { ids, cannot: [...tools.cannot, ...unreachable.map(name => 'not seeded: ' + name)] };
}
