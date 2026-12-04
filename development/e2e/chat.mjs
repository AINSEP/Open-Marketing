import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { until } from './environment.mjs';
import { matches, query, runIds, runRecords } from './evidence.mjs';

const reply = '[data-agent-label="A reply from the assistant"]';
const draft = '[data-agent-label="Message draft"]';

export async function openChat({ page }) {
  if (!(await page.locator(draft).isVisible()))
    await page.locator('[data-agent-element="chat-dock-toggle"]').click();
  await page.locator(draft).waitFor();
}

// The durable run row is the receipt: it does not depend on how Studio transports the request.
async function send({ ctx, prompt }) {
  const { page } = ctx.session;
  const db = ctx.files.db;
  const known = new Set(runIds({ db }));
  await openChat({ page });
  await page.locator(draft).fill(prompt);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  return until({ label: 'Studio to start a run for the chat prompt', timeout: 30_000,
    check: () => runIds({ db }).find(id => !known.has(id)) });
}

async function reviewCard({ ctx, card, expected, approvalInCanvas }) {
  const path = '/api/safety/approvals/' + encodeURIComponent(card.cardId);
  const current = await ctx.api({ path });
  const before = query({ db: ctx.files.db, sql: 'SELECT status FROM safety_confirmations WHERE card_id=?', params: [card.cardId] });
  assert.equal(before[0]?.status, 'pending', 'Exact card has no pending durable confirmation');
  assert.equal(current.operationId, card.operationId, 'Owner card does not match the run operation');
  assert.equal(current.argumentsDigest, card.argumentsDigest, 'Owner card digest differs from the event');
  await cancelCard({ page: ctx.session.page, card, approvalInCanvas });
  if (expected) {
    assert(matches({ value: card, expected }), 'Card arguments or classification differ');
    assert.deepEqual([...card.allowedChoices].sort(), ['allow', 'cancel'], 'Expected exact Allow/Cancel choices');
  }
}

async function cancelCard({ page, card, approvalInCanvas }) {
  const matchingCard = page.locator('article.approval-card')
    .filter({ has: page.getByText(card.operationId, { exact: true }) })
    .filter({ has: page.getByText(card.argumentsDigest, { exact: true }) });
  const assistant = page.getByLabel('Assistant', { exact: true }).locator(matchingCard);
  const canvas = approvalInCanvas ? page.getByLabel('Workspace canvas', { exact: true }).locator(matchingCard) : undefined;
  await canvas?.waitFor({ state: 'visible' });
  await assistant.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 15_000 });
  await Promise.all([assistant.waitFor({ state: 'detached' }), canvas?.waitFor({ state: 'detached' })]);
}

async function observeRun({ ctx, runId, allowCards, approvalInCanvas }) {
  const handled = new Set();
  return until({ label: 'chat terminal state', timeout: ctx.live ? 300_000 : 60_000, async check() {
    const [run] = runRecords({ db: ctx.files.db, runId });
    for (const card of run?.cards ?? []) {
      if (handled.has(card.cardId)) continue;
      await reviewCard({ ctx, card, expected: allowCards[handled.size], approvalInCanvas });
      handled.add(card.cardId);
    }
    return run?.status !== 'running' && run;
  } });
}

export async function prompt({ ctx, step }) {
  const { page } = ctx.session;
  const previous = await page.locator(reply).count();
  await writeFile(join(ctx.state, 'e2e-values.json'), JSON.stringify({ ...ctx.values, prompt: step.text }), { mode: 0o600 });
  if (step.midstream?.dropStartReceipt) await dropStartReceipt({ page });
  const runId = await send({ ctx, prompt: step.text });
  if (step.midstream) await holdStream({ ctx, step, runId, previous });
  const run = await observeRun({ ctx, runId, allowCards: step.cards ?? [], approvalInCanvas: step.approvalInCanvas });
  assert.equal(run.status, 'completed', 'Chat run did not complete');
  assert.equal(run.cards.length, step.cards?.length ?? 0, 'Unexpected chat approval count');
  for (const card of run.cards) assertCancelled({ ctx, run, card });
  for (const pattern of ctx.scenario.expect.forbidText) {
    if (RegExp(pattern, 'i').test(run.text))
      throw Object.assign(new Error('Assistant asked for discoverable information (' + pattern + ')'), { unwantedQuestion: true });
  }
  await verifyReplyFacts({ page, run, facts: step.facts ?? [] });
  if (step.reply) await singleReply({ page, text: step.reply, previous, reopen: !!step.midstream && ctx.scenario.expect.reopenReply });
  return run;
}

/** @param {{ page: import('playwright-core').Page }} required */
async function dropStartReceipt({ page }) {
  await page.route('**/api/runs', route => loseStartResponse({ route }), { times: 1 });
}

/** Let the real server accept the message and lose only Studio's start response.
 * @param {{ route: import('playwright-core').Route }} required */
async function loseStartResponse({ route }) {
  const response = await route.fetch({ maxRetries: 0 });
  if (!response.ok()) return route.fulfill({ response });
  await route.abort();
}

function assertCancelled({ ctx, run, card }) {
  assert(run.calls.some(({ operationId, receipt }) => operationId === card.operationId &&
    receipt?.card_id === card.cardId && receipt.status === 'cancelled'),
  'Exact card has no canceled run-scoped operation receipt');
  assert(run.events.some(({ payload }) => matches({ value: payload, expected: {
    type: 'confirmation_resolved', cardId: card.cardId, operationId: card.operationId, status: 'cancelled',
  } })), 'Run did not observe the canceled card');
}

async function verifyReplyFacts({ page, run, facts }) {
  for (const fact of facts) {
    assert(run.text.includes(fact), 'Persisted reply omitted fixture fact ' + fact);
    await page.locator(reply).last().filter({ hasText: fact }).waitFor();
  }
}

async function holdStream({ ctx, step, runId, previous }) {
  const { page } = ctx.session;
  await page.locator(reply).filter({ hasText: step.midstream.first }).waitFor();
  assert.equal(await page.locator(reply).count(), previous + 1, 'Streaming reply was duplicated before reload');
  const [current] = runRecords({ db: ctx.files.db, runId });
  assert.equal(current?.status, 'running', 'Expected the same run still streaming');
  if (step.midstream.layout) await dockBounds({ page });
  if (step.midstream.reload) {
    await page.reload();
    await openChat({ page });
    await page.locator(reply).filter({ hasText: step.midstream.first }).waitFor();
    assert.equal(runRecords({ db: ctx.files.db, runId })[0]?.status, 'running',
      'Expected reattachment while the same run was active');
  }
  await writeFile(join(ctx.state, 'e2e-release'), 'release\n', { mode: 0o600 });
}

async function singleReply({ page, text, previous, reopen }) {
  await page.locator(reply).filter({ hasText: text }).waitFor();
  assert.equal(await page.locator(reply).count(), previous + 1, 'Prompt rendered duplicate assistant replies');
  if (reopen) {
    await page.reload();
    await openChat({ page });
    await page.locator(reply).filter({ hasText: text }).waitFor();
    assert.equal(await page.locator(reply).count(), previous + 1, 'Reload rendered duplicate assistant replies');
  }
}

function overlaps({ left, right }) {
  return left.x < right.x + right.width && right.x < left.x + left.width &&
    left.y < right.y + right.height && right.y < left.y + left.height;
}

async function dockBounds({ page }) {
  const dock = page.locator('#om-chat');
  const els = [dock.getByRole('heading', { level: 2 }).first(), dock.locator('[data-chat-addons]'),
    dock.getByText(/Cost unknown.*Partial total/)];
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: width === 1024 ? 768 : 900 });
    const outer = await dock.boundingBox();
    const [title, chip, cost] = await Promise.all(els.map(element => element.boundingBox()));
    assert(outer && title && chip && cost, 'Dock title, plugin chip and cost must all be visible');
    assert([title, chip, cost].every(box => box.x >= outer.x - 1 && box.x + box.width <= outer.x + outer.width + 1),
      'Dock title, plugin chip or cost overflows');
    assert(!overlaps({ left: title, right: chip }) && !overlaps({ left: title, right: cost }) &&
      !overlaps({ left: chip, right: cost }), 'Dock title, plugin chip and cost overlap');
  }
}
