/** Transcripts, drawn cards and approval cards, made by typing into the real chat with the scripted model. */
import { DatabaseSync } from 'node:sqlite';
import { cardRuns, chatTurns } from './chat-turns.mjs';

async function connectModel({ api, ctx }) {
  const connectionId = 'fixture-model';
  await api({ path: '/api/addons/v1/integrations/token', body: { pluginId: 'openai', connectionId, plaintext: ctx.key } });
  await api({ path: '/api/assistant/settings',
    body: { mode: 'model', provider: 'openai', model: 'gpt-5.2', effort: 'medium', connectionId } });
}

/** A blank chat. A reload restores the last conversation, and one still waiting on its card disables "New chat".
 * @param {{ page: import('playwright-core').Page, origin: string }} required */
async function openChat({ page, origin }) {
  await page.goto(origin + '/#/chat');
  await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('om.open-conversation.'))
    .forEach(key => localStorage.removeItem(key)));
  await page.reload();
  await page.locator('[data-agent-label="Message draft"]').waitFor({ timeout: 20_000 });
}

/** A new conversation where the header offers one; otherwise the transcripts share a conversation.
 * @param {{ page: import('playwright-core').Page, prompt: string }} required */
async function send({ page, prompt }) {
  const fresh = page.getByRole('button', { name: /^New (chat|conversation)$/i }).first();
  if (await fresh.isVisible()) await fresh.click();
  await page.locator('[data-agent-label="Message draft"]').fill(prompt);
  // Chrome can drop a response body before it is read, so take the receipt on its way through.
  let receipt;
  /** @param {import('playwright-core').Route} route */
  const keep = async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const response = await route.fetch();
    receipt = await response.json();
    await route.fulfill({ response });
  };
  await page.route('**/api/runs', keep);
  try {
    const answered = page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/runs', { timeout: 20_000 });
    await Promise.all([answered, page.getByRole('button', { name: 'Send', exact: true }).click({ timeout: 20_000 })]);
  } finally { await page.unroute('**/api/runs', keep); }
  const { value, error } = receipt;
  if (!value) throw new Error('Run did not start: ' + JSON.stringify(error).slice(0, 200));
  return value;
}

/** A fixed title, so the photo run can open this transcript again. */
const name = ({ tool, conversationId, prompt }) => tool({ name: 'om_conversation_rename', input: { conversationId, title: prompt } });

function database({ ctx, work }) {
  const db = new DatabaseSync(ctx.files.db);
  try { db.exec('PRAGMA busy_timeout = 5000'); return work({ db }); }
  finally { db.close(); }
}

const cardIds = ({ ctx }) => Array.from(database({ ctx, work: ({ db }) => db.prepare('SELECT card_id FROM safety_confirmations').all() }))
  .map(({ card_id }) => card_id);

function expire({ ctx, cardId }) {
  database({ ctx, work: ({ db }) => db.prepare("UPDATE safety_confirmations SET expires_at = ?, payload = json_set(payload, '$.card.expiresAt', ?) WHERE card_id = ?")
    .run(1, 1, cardId) });
}

/** The end of the run's own events, which say why no card was asked for. */
async function runTail({ api, runId }) {
  try {
    const { status, events } = await api({ path: '/api/runs/' + encodeURIComponent(runId) + '/events?after=0' });
    // Which steps ran, then the last thing said or returned before the run ended.
    const last = events.findLast(({ kind }) => kind !== 'ended');
    return status + ' [' + events.map(({ kind }) => kind).join(' ') + '] ' + JSON.stringify(last?.payload ?? '').slice(0, 160);
  } catch (error) { return error.message.slice(0, 180); }
}

async function newCard({ page, ctx, known }) {
  for (let step = 0; step < 60; step += 1) {
    const found = cardIds({ ctx }).find(id => !known.has(id));
    if (found) return found;
    await page.waitForTimeout(500);
  }
  return undefined;
}

async function cardRun({ run, api, ctx, answer, tool }) {
  const known = new Set(cardIds({ ctx }));
  await openChat(ctx);
  const { conversationId, runId } = await send({ page: ctx.page, prompt: run.prompt });
  const cardId = await newCard({ page: ctx.page, ctx, known });
  if (!cardId) throw new Error('No approval card for "' + run.prompt + '": ' + await runTail({ api, runId }));
  if (run.after === 'cancel') await answer({ cardId, choice: 'cancel' });
  if (run.after === 'expire') expire({ ctx, cardId });
  await ctx.page.waitForTimeout(2_000);
  await name({ tool, conversationId, prompt: run.prompt });
}

export async function chat({ api, ctx, answer, tool, many }) {
  await connectModel({ api, ctx });
  await openChat(ctx);
  const plain = Object.keys(chatTurns).filter(prompt => !cardRuns.some(({ prompt: card }) => card === prompt));
  await many({ label: 'chat transcripts', count: plain.length, work: async ({ i }) => {
    const { conversationId } = await send({ page: ctx.page, prompt: plain[i] });
    // The run is over when the draft can be sent again; a failed run shows its error the same way.
    await ctx.page.waitForTimeout(6_000);
    await name({ tool, conversationId, prompt: plain[i] });
  } });
  await many({ label: 'approval cards', count: cardRuns.length, work: ({ i }) => cardRun({ run: cardRuns[i], api, ctx, answer, tool }) });
}
