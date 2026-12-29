// Photograph every screen for people to judge: node development/e2e/ui-pass/capture.mjs --set pilot|core|full
// --shard i/n --out dir. A photo is never a pass; a screen that could not be opened is "not seen".
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { dialogs, notAutomated, shardOf, units } from './plan.mjs';
import { photographDialog, photographScreen } from './screen.mjs';
import { openSession } from './session.mjs';

const reason = ({ error }) => String(error?.message ?? error).split('\n')[0].slice(0, 300);

function notSeen({ unit, view = {}, why }) {
  return { screen: unit.screen, state: unit.state, ...view, status: 'not seen', reason: why };
}

/** One picture of what was there the first time a screen could not be photographed. */
async function failurePhoto({ session, unit, out }) {
  const file = [unit.screen, unit.state, 'failure'].join('--') + '.jpg';
  session.failed ??= new Set();
  if (session.failed.has(file)) return {};
  session.failed.add(file);
  return session.page.screenshot({ path: join(out, file), type: 'jpeg', quality: 70 }).then(() => ({ file }), () => { /* A failed screenshot does not supply an evidence path. */ return {}; });
}

async function photograph({ session, unit, view, out }) {
  if (unit.id && !session.ids[unit.id]) return notSeen({ unit, view, why: 'No seeded ' + unit.id + ' record' });
  const target = unit.id ? { ...unit, hash: unit.hash({ value: session.ids[unit.id] }) } : unit;
  const take = unit.dialog ? photographDialog : photographScreen;
  try {
    const result = await take({ session, unit: target, view, out });
    return { screen: unit.screen, state: unit.state, ...view, status: 'photographed', ...result };
  } catch (error) {
    session.look = undefined;
    return { ...notSeen({ unit, view, why: reason({ error }) }), ...await failurePhoto({ session, unit, out }) };
  }
}

/** One app per data state; "empty" never seeds.
 * @param {{ state: string, list: Array<{ screen: string, state: string, views: object[] }>, out: string,
 *   rows: object[], cannot: string[] }} required */
async function runState({ state, list, out, rows, cannot }) {
  let session;
  try { session = await openSession({ seeded: state !== 'empty' }); }
  catch (error) {
    rows.push(...list.flatMap(unit => unit.views.map(view => notSeen({ unit, view, why: 'App did not start: ' + reason({ error }) }))));
    return;
  }
  cannot.push(...session.cannot);
  try {
    for (const unit of list) for (const view of unit.views) {
      rows.push(await photograph({ session, unit, view, out }));
      await writeFile(join(out, 'findings-part.json'), JSON.stringify({ rows, cannot }));
    }
  } finally { await session.close(); }
}

async function main() {
  const { values } = parseArgs({ options: { set: { type: 'string', default: 'pilot' },
    shard: { type: 'string', default: '1/1' }, out: { type: 'string', default: 'test-results/ui-pass' } } });
  if (!['pilot', 'core', 'full'].includes(values.set)) throw new Error('--set must be pilot, core or full');
  const out = resolve(values.out);
  await mkdir(out, { recursive: true });
  const list = shardOf({ list: units({ set: values.set }), shard: values.shard });
  const rows = [], cannot = [];
  if (values.set !== 'pilot' && values.shard.startsWith('1/')) {
    const known = new Set(dialogs.map(({ screen }) => screen));
    rows.push(...notAutomated.filter(screen => !known.has(screen))
      .map(screen => ({ screen, status: 'not seen', reason: 'The script cannot open this yet' })));
  }
  for (const state of new Set(list.map(unit => unit.state)))
    await runState({ state, list: list.filter(unit => unit.state === state), out, rows, cannot });
  await writeFile(join(out, 'findings-' + values.shard.replace('/', '-of-') + '.json'),
    JSON.stringify({ set: values.set, shard: values.shard, cannot: [...new Set(cannot)], rows }, null, 1) + '\n');
  await rm(join(out, 'findings-part.json'), { force: true });
  if (!rows.some(row => row.status === 'photographed')) throw new Error('No screen was photographed');
}

await main();
