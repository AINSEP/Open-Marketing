import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openChat } from '../chat.mjs';
import { until } from '../environment.mjs';
import { matches, query, runIds, runRecords } from '../evidence.mjs';

const review = 'Anyone with this link can watch e2e-video.mp4. Share via Google Drive?';
const prompt = 'Check whether my fixture video is shared, publish a view link and verify the recorded link.';
const reply = 'I published and verified the approved fixture share link.';

/** The compact Share card intentionally does not display an operation ID or digest.
 * Check both against the pending server card and the trusted Studio answer instead. */
export async function approveFixtureMediaShare({ ctx }) {
  assert(ctx.scenario.id === '17' && !ctx.live, 'Share helper requires the fake Drive case');
  const { page } = ctx.session;
  const { db } = ctx.files;
  const previous = new Set(runIds({ db }));
  await writeFile(join(ctx.state, 'e2e-values.json'), JSON.stringify({ ...ctx.values, prompt }), { mode: 0o600 });
  await openChat({ page });
  await page.locator('[data-agent-label="Message draft"]').fill(prompt);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const run = await until({ label: 'fixture share review', check: () =>
    runRecords({ db }).find(item => !previous.has(item.id) && item.cards.length) });
  const { card, path } = await fixtureReview({ ctx, run });
  await answerShare({ page, card, path });
  await until({ label: 'fixture share completion', check: () =>
    runRecords({ db, runId: run.id }).some(item => item.status === 'completed' && item.text === reply) });
}

async function fixtureReview({ ctx, run }) {
  assert.equal(run.cards.length, 1, 'Expected one exact share card');
  const [card] = run.cards;
  const expected = { classification: 'write', arguments: { tool: 'media_share', review,
    input: { mediaId: ctx.values.media.items[0].id, provider: 'google-workspace' } } };
  assert(matches({ value: card, expected }), 'Share card does not name the exact fixture input');
  assert.deepEqual([...card.allowedChoices].sort(), ['allow', 'cancel']);
  const path = '/api/safety/approvals/' + encodeURIComponent(card.cardId);
  const [pending] = query({ db: ctx.files.db, sql: 'SELECT status FROM safety_confirmations WHERE card_id=?', params: [card.cardId] });
  assert.equal(pending?.status, 'pending', 'Share approval is not pending');
  const current = await ctx.api({ path });
  assert.equal(current.argumentsDigest, card.argumentsDigest);
  assert.equal(current.operationId, card.operationId);
  assert.equal(current.cardId, card.cardId);
  return { card, path };
}

async function answerShare({ page, card, path }) {
  const article = page.getByLabel('Assistant', { exact: true }).getByRole('article', { name: review, exact: true });
  const [request] = await Promise.all([
    page.waitForRequest(new URL(path + '/answer', page.url()).href),
    article.getByRole('button', { name: 'Share', exact: true }).click(),
  ]);
  assert.equal(request.method(), 'POST');
  assert(matches({ value: request.postDataJSON(), expected: {
    cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
  } }), 'Studio answered a different share review');
}
