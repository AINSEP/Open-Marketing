import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openChat } from './chat.mjs';
import { cliSelection } from './cli-runtimes.mjs';
import { loopback, until } from './environment.mjs';

const inventoryRoute = '/internal/v1/cli-runtimes';
const ownerSettings = '/api/assistant/settings';

function entry({ id, state, model, name, effort }) {
  return { runtimeId: id, name, installed: true, discoveryPending: !state, authStatus: state ? 'ok' : 'unknown',
    modelsSource: state ? 'live' : 'unknown', models: state ? [{ id: model, label: model, reasoning: [{ id: effort, label: effort }] }] : [],
    reasoningOptions: [{ id: effort, label: effort }], supportsNativeToolAccess: true, fullAccessOnly: false, httpBridge: true, transport: 'flags' };
}

function inventory({ state }) {
  const codex = cliSelection({ runtime: 'codex' });
  const claude = cliSelection({ runtime: 'claude' });
  return { runtimes: [
    entry({ ...codex, name: 'Codex CLI', state: existsSync(join(state, 'picker-codex')) }),
    entry({ ...claude, name: 'Claude Code', state: existsSync(join(state, 'picker-claude')) }),
  ], launches: [] };
}

// Only fake daemon discovery facts. The real server, settings dispatcher,
// Jini picker, durable settings store and all other daemon routes are intact.
export function installPickerInventory({ effects, state }) {
  const original = effects.runtime.fetch;
  /** @type {typeof fetch} */
  const read = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname !== inventoryRoute) return original(input, init);
    loopback({ address: url.origin });
    return Promise.resolve(Response.json({ ok: true, value: inventory({ state }) }));
  };
  effects.runtime.fetch = read;
}

export async function pickerWitness({ ctx }) {
  const { page } = ctx.session;
  const receipts = [];
  ctx.observations = { ...ctx.observations, pickerWrites: receipts };
  /** @type {import('playwright-core').Page} */
  const browser = page;
  browser.on('response', response => subscribe({ response, receipts }));
  await openChat({ page });
  await until({ label: 'pending runtime discovery', timeout: 30_000, check: async () => {
    const { runtimes } = await ctx.api({ path: ownerSettings });
    return runtimes.some(({ runtimeId, discoveryPending }) => runtimeId === 'codex' && discoveryPending);
  } });
  assert.equal(await page.getByText(/^Checking your AI tools|^Waiting for the active model catalog/).filter({ visible: true }).count(), 0,
    'Discovery showed a loading banner');
  await releaseDiscovery({ ctx, runtime: 'codex' });
  await saved({ ctx, runtime: 'codex' });
  await releaseDiscovery({ ctx, runtime: 'claude' });
  await until({ label: 'Claude discovery to settle', timeout: 30_000, check: async () => {
    const { runtimes } = await ctx.api({ path: ownerSettings });
    return runtimes.some(({ runtimeId, available, discoveryPending }) => runtimeId === 'claude' && available && !discoveryPending);
  } });
  const choose = page.getByRole('button', { name: 'Choose agent', exact: true });
  await choose.click();
  const option = page.getByRole('radio', { name: /^Claude Code/ });
  await option.click();
  await saved({ ctx, runtime: 'claude' });
  assert.deepEqual(receipts.map(({ runtimeId, status }) => ({ runtimeId, status })), [{ runtimeId: 'codex', status: 200 }, { runtimeId: 'claude', status: 200 }],
    'Expected one automatic selection then one successful manual save');
  assert.equal(await page.locator('article.approval-card').filter({ visible: true }).count(), 0, 'Runtime selection showed a card');
  await page.reload();
  await openChat({ page });
  await saved({ ctx, runtime: 'claude' });
  await choose.click();
  await option.and(page.locator('[aria-checked=true]')).waitFor();
  assert.equal(receipts.length, 2, 'Reload resubmitted the assistant selection');
}

function releaseDiscovery({ ctx, runtime }) {
  return writeFile(join(ctx.state, 'picker-' + runtime), '', { mode: 0o600 });
}

function saved({ ctx, runtime }) {
  const want = cliSelection({ runtime });
  return until({ label: 'saved picker runtime ' + want.id, timeout: 30_000, check: async () => {
    const { settings } = await ctx.api({ path: ownerSettings });
    return settings.mode === 'cli' && settings.runtimeId === want.id && settings.model === want.model;
  } });
}

function subscribe({ response, receipts }) {
  const request = response.request();
  if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/tools/call') return;
  const call = request.postDataJSON();
  if (call?.name === 'om_assistant_settings_set') receipts.push({ runtimeId: call.input.runtimeId, model: call.input.model, effort: call.input.effort, status: response.status() });
}
