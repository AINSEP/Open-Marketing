import assert from 'node:assert/strict';
import { prompt } from './chat.mjs';
import { query } from './evidence.mjs';
import { showSettings } from './journeys.mjs';

const highlighted = '[data-agent-element^="brand-voice-"].agent-highlight';
const voiceUse = 'textarea[data-agent-element="brand-voice-use"]';
const revisions = 'SELECT revision, json_extract(record_json, \'$.kit.voice.use[0]\') AS firstLine FROM brand_revision ORDER BY revision';

export async function compareWatch({ ctx }) {
  const { page } = ctx.session;
  const settings = await showSettings({ page });
  await settings.getByRole('radio', { name: 'Prefer watch', exact: true }).click();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await runWatched({ ctx, page });
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await runBackground({ ctx, page });
  const evidence = query({ db: ctx.files.db, sql: revisions });
  assert.deepEqual(evidence.slice(-2).map(({ firstLine }) => firstLine), ['Short sentences', 'Short sentences'],
    'Watch and background did not save the same fixture voice');
}

async function runWatched({ ctx, page }) {
  const existing = query({ db: ctx.files.db, sql: revisions });
  const progress = checkStage({ ctx, page, existing });
  const run = prompt({ ctx, step: { text: 'Watch me update the fixture brand voice to Short sentences.' } });
  const [staging, outcome] = await Promise.allSettled([progress, run]);
  if (outcome.status === 'rejected') throw outcome.reason;
  if (staging.status === 'fulfilled') return;
  const saved = query({ db: ctx.files.db, sql: revisions }).at(-1);
  assert(saved?.firstLine !== 'Short sentences' || saved.revision !== 2, 'Watch did not stage the saved voice on screen');
  throw staging.reason;
}

async function checkStage({ ctx, page, existing }) {
  await page.locator(highlighted).first().waitFor();
  await page.locator('#om-chat').getByText(/^Working on screen/).waitFor();
  // Read the visible field first, then the durable store: a staged value seen before an unchanged
  // revision proves the owner saw the new voice on screen before anything was persisted.
  const staged = await page.locator(voiceUse).inputValue();
  assert.deepEqual(query({ db: ctx.files.db, sql: revisions }), existing, 'The brand draft was saved before visible staging');
  assert.equal(staged, 'Short sentences', 'Watch highlighted the brand form without staging the new voice');
}

async function runBackground({ ctx, page }) {
  const route = page.url();
  await page.evaluate(({ selector }) => {
    window.__omE2eBrandHighlights = 0;
    const observer = new MutationObserver(() => {
      if (document.querySelector(selector)) window.__omE2eBrandHighlights += 1;
    });
    observer.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['class'] });
  }, { selector: highlighted });
  await prompt({ ctx, step: { text: 'Save the same fixture voice values. Do it in the background.' } });
  assert.equal(await page.evaluate(() => window.__omE2eBrandHighlights), 0, 'Background work highlighted a brand field');
  assert.equal(page.url(), route, 'Background work navigated the owner away');
}
