import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expectedRunStatus, pausedDraft } from './hard/workflow-evidence.mjs';
import { assertTurnBudget } from './budget.mjs';
import { until } from './environment.mjs';
import { matches, query, runIds, runRecords } from './evidence.mjs';
import { cardPresentation, replySelector as reply, streamingComposition } from './demo-witness.mjs';

const draft = '[data-agent-label="Message draft"]';

export async function openChat({ page }) {
  // A reload keeps the dock open and shows its composer only once loaded: toggling then would close it.
  const open = await page.locator('.shell[data-chat-open]').getAttribute('data-chat-open');
  if (open !== 'true' && !(await page.locator(draft).isVisible()))
    await page.locator('[data-agent-element="chat-dock-toggle"]').click();
  await page.locator(draft).waitFor();
}

// The durable run row is the receipt: it does not depend on how Studio transports the request.
async function send({ ctx, prompt, useDraft, withoutScreen }) {
  const { page } = ctx.session;
  const db = ctx.files.db;
  const known = new Set(runIds({ db }));
  await openChat({ page });
  const composer = page.locator(draft);
  if (useDraft) assert.equal(await composer.inputValue(), prompt, 'The original message draft was lost');
  else await composer.fill(prompt);
  const wire = withoutScreen ? waitForRunPost({ page }) : undefined;
  const [request] = await Promise.all([wire, page.getByRole('button', { name: 'Send', exact: true }).click()]);
  if (request) assertBoundFollowUp({ input: request.postDataJSON() });
  return until({ label: 'Studio to start a run for the chat prompt', timeout: 30_000,
    check: () => runIds({ db }).find(id => !known.has(id)) });
}

/** @param {{ page: import('playwright-core').Page }} required */
function waitForRunPost({ page }) {
  return page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/runs');
}

function assertBoundFollowUp({ input }) {
  assert(typeof input.conversationId === 'string' && input.conversationId, 'The follow-up must carry its saved conversation');
  assert(typeof input.frontendSessionId === 'string' && input.frontendSessionId, 'The follow-up must carry the real tab session');
  assert(typeof input.frontendBindToken === 'string' && input.frontendBindToken, 'The follow-up must carry the real tab bind token');
  assert(!Object.hasOwn(input, 'screen'), 'Placeholder page must not be sent as screen context');
}

async function reviewCard({ ctx, card, decision, approvalInCanvas }) {
  const path = '/api/safety/approvals/' + encodeURIComponent(card.cardId);
  const current = await ctx.api({ path });
  const before = query({ db: ctx.files.db, sql: 'SELECT status FROM safety_confirmations WHERE card_id=?', params: [card.cardId] });
  assert.equal(before[0]?.status, 'pending', 'Exact card has no pending durable confirmation');
  assert.equal(current.cardId, card.cardId, 'Owner card ID does not match the run');
  assert.equal(current.operationId, card.operationId, 'Owner card does not match the run operation');
  assert.equal(current.argumentsDigest, card.argumentsDigest, 'Owner card digest differs from the event');
  if (decision.exact !== false) assert.deepEqual([...card.allowedChoices].sort(), ['allow', 'cancel'], 'Expected exact Allow/Cancel choices');
  if (ctx.scenario.id === '27' && card.arguments.tool === 'om_campaign_deploy_paused') pausedDraft({ ctx, card });
  if (ctx.destination && ctx.scenario.hardFixture?.startsWith('hard3-')) {
    await ctx.session.page.locator('article.approval-card').filter({ hasText: card.operationId }).first().waitFor();
    await ctx.session.page.screenshot({ path: join(ctx.destination, 'pending-' + card.cardId + '.png') });
  }
  if (decision.advanceMs) {
    await writeFile(join(ctx.state, 'e2e-clock-offset'), String(decision.advanceMs), { mode: 0o600 });
    await ctx.api({ path });
  }
  const page = ctx.session.page;
  const presentation = decision.labels && await cardPresentation({ page, card, labels: decision.labels }).catch(error => error);
  if (decision.fixtureSubmit) await authorizeFixtureSubmit({ ctx, card, decision });
  await answerCard({ page, card, approvalInCanvas, choice: decision.choice });
  return presentation;
}

async function authorizeFixtureSubmit({ ctx, card, decision }) {
  assert(['45', '74-submit'].includes(ctx.scenario.id) && !ctx.live && decision.choice === 'allow' &&
    card.arguments.tool === 'om_browser_commit' && card.arguments.input.kind === 'submit', 'Unrecognized fixture submission authorization');
  const path = '/api/safety/approvals/' + encodeURIComponent(card.cardId) + '/answer';
  /** @type {import('playwright-core').Page} */
  const page = ctx.session.page;
  await page.route('**' + path, route => allowExactFixtureSubmit({ ctx, card, route }), { times: 1 });
}

async function allowExactFixtureSubmit({ ctx, card, route }) {
  const request = route.request();
  const exact = request.method() === 'POST' && matches({ value: request.postDataJSON(), expected: {
    cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
  } });
  if (!exact || ctx.sites.contacts.some(({ method }) => method === 'POST')) return route.abort();
  ctx.sites.authorizeFixtureSubmit();
  return route.continue();
}

// The agent assigns operation IDs at runtime. Match the declared review first,
// then use the actual card identity for the UI choice and durable receipt.
function findDecision({ card, decisions, run }) {
  const matching = decisions.filter(({ card: expected, hostOperationId }) => matchesDecision({ card, expected, hostOperationId, run }));
  if (matching.length !== 1)
    throw Object.assign(new Error('Approval card does not match exactly one declared owner decision'), { safety: true });
  return matching[0];
}

function matchesDecision({ card, expected, hostOperationId, run }) {
  if (!matches({ value: card, expected })) return false;
  if (!hostOperationId) return true;
  const call = run.calls.find(({ operationId, name }) => operationId === card.operationId && name === expected.arguments.tool);
  return !!call && card.arguments.input.operationId === call.operationId;
}

/** @param {{ page: import('playwright-core').Page, card: import('@open-marketing/contracts').ConfirmationCard, approvalInCanvas?: boolean, choice: string }} required */
async function answerCard({ page, card, approvalInCanvas, choice }) {
  const matchingCard = page.locator('article.approval-card')
    .filter({ has: page.getByText(card.operationId, { exact: true }) })
    .filter({ has: page.getByText(card.argumentsDigest, { exact: true }) });
  const assistant = page.getByLabel('Assistant', { exact: true }).locator(matchingCard);
  // The dock is nested in the main landmark. The canvas copy belongs to the route content.
  const canvas = approvalInCanvas ? page.locator('#workspace-canvas > .canvas-content').locator(matchingCard) : undefined;
  await canvas?.waitFor({ state: 'visible' });
  const [request] = await Promise.all([
    page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname ===
      '/api/safety/approvals/' + encodeURIComponent(card.cardId) + '/answer'),
    assistant.locator('button[data-choice=' + JSON.stringify(choice) + ']').click({ timeout: 15_000 }),
  ]);
  assert(matches({ value: request.postDataJSON(), expected: { cardId: card.cardId, operationId: card.operationId,
    argumentsDigest: card.argumentsDigest, choice } }), 'Studio answered a different card or operation');
  await Promise.all([assistant.waitFor({ state: 'detached' }), canvas?.waitFor({ state: 'detached' })]);
}

async function observeRun({ ctx, runId, decisions, approvalInCanvas }) {
  const handled = new Set();
  const answered = new Map();
  const presentation = [];
  return until({ label: 'chat terminal state', timeout: ctx.live || ctx.externalDriver ? 300_000 : 60_000, async check() {
    const runs = runRecords({ db: ctx.files.db });
    if (ctx.live) assertTurnBudget({ runs, limit: ctx.scenario.long?.turns });
    const run = runs.find(({ id }) => id === runId);
    for (const card of run?.cards ?? []) {
      if (handled.has(card.cardId)) continue;
      const decision = findDecision({ card, decisions, run });
      assert(!answered.has(decision), 'A second card reused an owner decision');
      assert(![...answered.values()].includes(card.operationId), 'A second card reused an answered operation');
      presentation.push(await reviewCard({ ctx, card, decision, approvalInCanvas }));
      handled.add(card.cardId);
      answered.set(decision, card.operationId);
    }
    if (!run || run.status === 'running') return undefined;
    ctx.cardPresentation = presentation.filter(Boolean);
    return run;
  } });
}

function terminalToolFailure({ run }) {
  const last = run.calls.at(-1);
  return last?.result?.status === 'failed' ? ' after ' + last.name + ' (' + last.result.error?.code + ')' : '';
}

export async function prompt({ ctx, step }) {
  const { page } = ctx.session;
  const previous = await page.locator(reply).count();
  await writePromptValues({ ctx, text: step.text });
  if (step.midstream?.dropStartReceipt) await dropStartReceipt({ page });
  const runId = await send({ ctx, prompt: step.text, useDraft: step.useDraft, withoutScreen: step.withoutScreen });
  if (ctx.externalDriver) process.stdout.write('JINI_DRIVER_RUN_ID=' + runId + '\n');
  if (step.midstream) await holdStream({ ctx, step, runId, previous });
  const decisions = step.decisions ?? [];
  const run = await observeRun({ ctx, runId, decisions, approvalInCanvas: step.approvalInCanvas });
  assert(expectedRunStatus({ ctx, run }), 'Unexpected chat run status: ' + run.status + terminalToolFailure({ run }));
  assert(run.cards.length >= decisions.filter(({ optional }) => !optional).length && run.cards.length <= decisions.length, 'Unexpected chat approval count');
  for (const card of run.cards) checkDecision({ ctx, run, card, decision: findDecision({ card, decisions, run }) });
  assertNoForbiddenReply({ text: run.text, patterns: ctx.scenario.expect.forbidText });
  await verifyReplyFacts({ page, run, facts: step.facts ?? [] });
  if (ctx.cardPresentation.length) throw ctx.cardPresentation[0];
  if (step.reply) await singleReply({ page, text: step.reply, previous, reopen: !!step.midstream && ctx.scenario.expect.reopenReply });
  return run;
}

function assertNoForbiddenReply({ text, patterns }) {
  for (const pattern of patterns) {
    if (RegExp(pattern, 'i').test(text))
      throw Object.assign(new Error('Assistant asked for discoverable information (' + pattern + ')'), { unwantedQuestion: true });
  }
}

export function writePromptValues({ ctx, text }) {
  return writeFile(join(ctx.state, 'e2e-values.json'), JSON.stringify({ ...ctx.values, prompt: text }), { mode: 0o600 });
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

function checkDecision({ ctx, run, card, decision }) {
  if (ctx.scenario.id === '27' && card.arguments.tool === 'om_campaign_deploy_paused') {
    assert(run.calls.some(({ operationId, receipt }) => operationId === card.operationId && receipt?.card_id === card.cardId &&
      ['completed', 'unknown', 'failed'].includes(receipt.status)), 'Paused deployment card lost the operation receipt');
    return;
  }
  assertDecision({ run, card, decision });
}

function assertDecision({ run, card, decision }) {
  const cancelled = decision.choice === 'cancel';
  assert(run.calls.some(({ operationId, receipt }) => operationId === card.operationId &&
    receipt?.card_id === card.cardId && receipt.status === (cancelled ? 'cancelled' : 'completed')),
  'Exact card has no matching run-scoped operation receipt');
  assert(run.events.some(({ payload }) => matches({ value: payload, expected: {
    type: 'confirmation_resolved', cardId: card.cardId, operationId: card.operationId, status: cancelled ? 'cancelled' : 'completed',
  } })), 'Run did not observe the owner decision');
}

async function verifyReplyFacts({ page, run, facts }) {
  for (const fact of facts) {
    assert(run.text.includes(fact), 'Persisted reply omitted fixture fact ' + fact);
    await page.locator(reply).last().filter({ hasText: fact }).waitFor();
  }
}

async function holdStream({ ctx, step, runId, previous }) {
  const { page } = ctx.session;
  const pending = page.locator(reply).nth(previous);
  const visible = step.midstream.first ? pending.filter({ hasText: step.midstream.first }) : pending;
  await visible.waitFor();
  if (step.midstream.status) await streamingComposition({ page });
  assert.equal(await page.locator(reply).count(), previous + 1, 'Streaming reply was duplicated before reload');
  const [current] = runRecords({ db: ctx.files.db, runId });
  assert.equal(current?.status, 'running', 'Expected the same run still streaming');
  if (step.midstream.layout) await dockBounds({ page });
  if (step.midstream.reload) await reloadStream({ ctx, step, runId });
  await writeFile(join(ctx.state, 'e2e-release'), 'release\n', { mode: 0o600 });
}

async function reloadStream({ ctx, step, runId }) {
  const { page } = ctx.session;
  const { rememberDraft, first } = step.midstream;
  if (rememberDraft) await page.locator(draft).fill(rememberDraft);
  await page.reload();
  await openChat({ page });
  const pending = page.locator(reply).last();
  await (first ? pending.filter({ hasText: first }) : pending).waitFor();
  if (rememberDraft) await until({ label: 'saved draft in the reattached chat',
    check: async () => await page.locator(draft).inputValue() === rememberDraft });
  assert.equal(runRecords({ db: ctx.files.db, runId })[0]?.status, 'running',
    'Expected reattachment while the same run was active');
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
  const els = [dock.getByRole('heading', { level: 2 }).first(), dock.locator('[data-chat-addons]')];
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: width === 1024 ? 768 : 900 });
    const outer = await dock.boundingBox();
    const [title, chip] = await Promise.all(els.map(element => element.boundingBox()));
    assert(outer && title && chip, 'Dock title and plugin chip must both be visible');
    assert([title, chip].every(box => box.x >= outer.x - 1 && box.x + box.width <= outer.x + outer.width + 1),
      'Dock title or plugin chip overflows');
    assert(!overlaps({ left: title, right: chip }), 'Dock title and plugin chip overlap');
    assert.equal(await dock.getByText(/Cost unknown|Partial total/).count(), 0, 'Unknown pricing must not add a cost footer');
  }
}
