import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ownerSetupTimeoutMs, until } from './environment.mjs';
import { openChat } from './chat.mjs';
import { matches } from './evidence.mjs';

export async function catalog({ ctx }) {
  const { page } = ctx.session;
  const packages = await ctx.api({ path: '/api/addons/v1/packages?kind=agent-plugin&limit=100' });
  assert.deepEqual(packages.items.map(({ id }) => id).sort(), ctx.manifests.map(({ id }) => id).sort(),
    'Public inventory differs from bundled manifests');
  assert.equal(packages.cursor, null, 'Fixture inventory exceeded its bound');
  await page.getByRole('link', { name: 'Agent Plugins', exact: true }).click();
  for (const id of ['tiktok-ads', 'browser-playwright', 'ainsep-browser', 'om-playbook']) {
    const search = page.getByRole('region', { name: 'Installed add-ons list' }).getByRole('searchbox');
    await search.fill(id);
    const toggle = page.getByRole('switch').and(page.locator('[data-addon-id=' + JSON.stringify(id) + ']'));
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute('aria-checked'), 'true', id + ' is not enabled in Studio');
  }
  const off = packages.items.filter(({ enabled }) => !enabled).map(({ id }) => id);
  assert.equal(off.length, 0, 'Bundled packages are disabled (' + off.join(', ') + ')');
}

async function connectedChat({ page }) {
  // The connected snapshot hydrates the transcript and can remount the menu.
  // The sidebar label is hidden when the rail is collapsed (narrow viewports), so wait for the state, not the visible text.
  await page.locator('#studio-sidebar[data-connection-state="connected"]').waitFor({ state: 'attached' });
  await openChat({ page });
}

async function gear({ page }) {
  await connectedChat({ page });
  await page.getByRole('button', { name: 'Chat settings' }).click();
}

/** The API keys button in the chat header. @param {{ page: import('playwright-core').Page }} required */
export function keysOpener({ page }) {
  return page.locator('#om-chat').getByRole('button', { name: 'API keys', exact: true });
}

export async function showSettings({ page }) {
  await gear({ page });
  await page.getByRole('menuitem', { name: 'More settings…', exact: true }).click();
  return page.getByRole('dialog', { name: 'Chat settings' });
}

async function watchChoice({ page, name, select }) {
  const option = page.getByRole('menuitemradio', { name, exact: true })
    .or(page.getByRole('radio', { name, exact: true }));
  if (select) await option.click();
  else assert(await option.isChecked(), 'Incorrect assistant work mode: ' + name);
}

export async function watchSurfaces({ page }) {
  const names = ['Auto', 'Prefer watch', 'Prefer background'];
  const dialog = await showSettings({ page });
  const dialogModes = dialog.getByRole('group', { name: 'Assistant work mode', exact: true });
  for (const name of names) await dialogModes.getByRole('radio', { name, exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await gear({ page });
  // Agent plugins also offers "Auto"; scope each check to the work-mode group.
  const gearModes = page.getByRole('group', { name: 'Assistant work mode', exact: true });
  for (const name of names) await gearModes.getByRole('menuitemradio', { name, exact: true }).waitFor();
}

export async function watch({ page }) {
  await openChat({ page });
  assert.equal(await page.locator('#om-chat header select').count(), 0, 'Raw watch select returned to the dock');
  for (const [before, after] of [['Auto', 'Prefer background'], ['Prefer background', 'Auto']]) {
    const settings = await showSettings({ page });
    await settings.waitFor();
    await watchChoice({ page, name: before });
    await watchChoice({ page, name: after, select: true });
    await page.reload();
  }
  const settings = await showSettings({ page });
  await settings.waitFor();
  await watchChoice({ page, name: 'Auto' });
}

/** @param {{ page: import('playwright-core').Page }} required */
export async function keysDialog({ page }) {
  await connectedChat({ page });
  await keysOpener({ page }).click();
  const modal = page.getByRole('dialog', { name: 'API keys' });
  await modal.getByRole('heading', { name: 'OpenAI', exact: true }).waitFor();
  return modal;
}

export async function apiKeys({ ctx }) {
  const { page } = ctx.session;
  const secret = 'sk-e2e_' + 'fixture'.repeat(9);
  const modal = await keysDialog({ page });
  const form = modal.getByRole('region', { name: 'OpenAI API key', exact: true });
  const input = form.getByLabel('API key', { exact: true });
  assert.equal(await input.getAttribute('type'), 'password', 'Provider secret field is not masked');
  await input.fill(secret);
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await form.getByText('Saved', { exact: true }).waitFor();
  await page.keyboard.press('Tab');
  assert(await modal.evaluate(element => element.contains(document.activeElement)), 'API keys dialog leaked keyboard focus');
  await modal.getByRole('button', { name: 'Close API keys' }).click();
  await keysOpener({ page }).click();
  await form.getByText('Saved', { exact: true }).waitFor();
  assert.equal(await input.inputValue(), '', 'Saved key populated the dialog');
  await input.fill('sk-e2e-unsaved-fixture');
  await modal.getByRole('button', { name: 'Close API keys' }).click();
  await keysOpener({ page }).click();
  await form.getByText('Saved', { exact: true }).waitFor();
  assert.equal(await input.inputValue(), '', 'Closing the dialog retained an unsaved secret');
  assert(!(await page.content()).includes(secret), 'Saved secret leaked into the page');
  assert(!(await readFile(ctx.files.db)).includes(secret), 'Saved secret leaked into plaintext SQLite');
}

export async function branding({ page }) {
  await page.getByRole('link', { name: 'Open Marketing dashboard' }).locator('svg').waitFor();
  const expected = [['250,677 378,510 492,664 704,433', '664,607 725,681'], ['M783,343 L750,474 L657,392 Z']];
  const mark = await page.evaluate(() => {
    const svg = document.querySelector('a.brand svg');
    return svg && [[...svg.querySelectorAll('polyline')].map(e => e.getAttribute('points')), [...svg.querySelectorAll('path')].map(e => e.getAttribute('d'))];
  });
  assert.deepEqual(mark, expected, 'Sidebar mark did not contain the Open Marketing mark');
  const icon = await page.evaluate(async () => {
    const href = document.querySelector('link[rel="icon"]')?.href;
    if (!href?.startsWith('data:image/svg+xml,')) return null;
    const image = new Image();
    image.src = href;
    await image.decode();
    const svg = new DOMParser().parseFromString(decodeURIComponent(href.split(',').slice(1).join(',')), 'image/svg+xml');
    return [[...svg.querySelectorAll('polyline')].map(e => e.getAttribute('points')), [...svg.querySelectorAll('path')].map(e => e.getAttribute('d'))];
  });
  assert.deepEqual(icon, expected, 'Decoded favicon did not contain the Open Marketing mark');
}

export async function ownerTool({ ctx, step }) {
  const operationId = step.operationId ?? randomUUID();
  const receipt = await ctx.api({ path: '/api/tools/call', body: { name: step.name, operationId, input: step.input } });
  if (receipt.cardId) await approveFixtureSetup({ ctx, step, operationId, cardId: receipt.cardId });
  const output = receipt.status === 'completed' ? receipt : await until({ label: 'owner setup receipt', timeout: ownerSetupTimeoutMs, check: async () => {
    const operation = await ctx.api({ path: '/api/tools/operations/' + operationId });
    return operation.status !== 'pending' && operation;
  } });
  assert.equal(output.status, 'completed', 'Owner fixture setup did not complete');
  if (step.save) ctx.values[step.save] = output.output;
}

async function approveFixtureSetup({ ctx, step, operationId, cardId }) {
  // Only these local fixture seeds can receive the one-time owner choice.
  assert(['om_account_bind', 'om_campaign_save_local', 'om_brand_save_draft', 'om_brand_confirm', 'om_forms_publish'].includes(step.name), 'Unexpected fixture setup approval');
  assert(step.ownerChoice === 'allow' && step.operationId === operationId, 'Fixture seed did not declare an exact owner decision');
  const path = '/api/safety/approvals/' + encodeURIComponent(cardId);
  const card = await ctx.api({ path });
  assert(matches({ value: card, expected: { cardId, operationId, classification: 'write',
    arguments: { tool: step.name, input: step.input } } }), 'Fixture setup card does not match the local seed');
  await ctx.api({ path: path + '/answer', body: { cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } });
}

export async function ownerHandoff({ ctx, path }) {
  const { page } = ctx.session;
  /** @type {import('playwright-core').ElectronApplication | undefined} */
  const app = ctx.session.app;
  const { tabs } = await ctx.api({ path: '/api/browser/state' });
  const analytics = path === '/reports?page=2';
  const origin = analytics ? ctx.sites.northstar : ctx.sites.origin;
  const tab = tabs.find(({ controller, origin: siteOrigin }) => controller === 'user' && siteOrigin === origin);
  assert(tab, 'Browser did not hand the fixture tab to the owner');
  ctx.values.handoffTab = tab.tabId;
  await page.getByRole('link', { name: 'Browser', exact: true }).click();
  const handBack = page.getByRole('region', { name: 'Open tabs' })
    .getByRole('listitem').filter({ hasText: 'You are in control' })
    .getByRole('button', { name: 'Hand back ' + origin, exact: true });
  await handBack.waitFor();
  const target = origin + path;
  if (analytics) ctx.sites.completeNorthstarSignIn();
  else await completeFixtureGate({ app, target });
  await handBack.click();
  await until({ label: 'owner handback', check: async () => {
    const state = await ctx.api({ path: '/api/browser/state' });
    return state.tabs.some(({ tabId, controller }) => tabId === tab.tabId && controller === 'agent');
  } });
}

/** @param {{ app?: import('playwright-core').ElectronApplication, target: string }} required */
async function completeFixtureGate({ app, target }) {
  const window = app?.windows().find(win => win.url() === target);
  if (window) await window.getByRole('link', { name: 'Complete fixture handoff' }).click();
  else {
    // Chrome exposes a private CDP pipe. Releasing the loopback gate here still
    // requires the owner to hand back the tab and OM to refresh it.
    const response = await fetch(target + '?owner=done', { redirect: 'error', signal: AbortSignal.timeout(5_000) });
    assert(response.ok, 'Fixture owner action failed');
  }
}

/** The installed-Chrome backend launches on first use and that launch is slow or briefly fails on CI desktops.
 * Wait (bounded) until a tabs list answers so the model turn reuses one live connection instead of racing the launch.
 * This asserts nothing about a turn: the scenario's own call receipts still decide the result. */
export async function chromeReady({ ctx }, { timeoutMs = 120_000 } = {}) {
  const deadline = performance.now() + timeoutMs;
  const signal = AbortSignal.timeout(timeoutMs);
  let last = 'no attempt';
  while (performance.now() < deadline) {
    const attempt = await chromeReadyAttempt({ ctx, signal });
    if (!attempt.ready) last = attempt.last;
    if (performance.now() >= deadline || signal.aborted) break;
    if (attempt.ready) return;
    // A non-retryable answer (no backend, forbidden) cannot improve by waiting.
    if (attempt.permanent) break;
    await new Promise(done => setTimeout(done, Math.min(1000, deadline - performance.now())));
  }
  assert.fail('Installed Chrome did not become ready: ' + last);
}

/** One tabs probe through the same owner tool route the model uses. */
async function chromeReadyAttempt({ ctx, signal }) {
  try {
    const receipt = await ctx.api({ path: '/api/tools/call', signal,
      body: { name: 'om_browser_tabs', operationId: randomUUID(), input: { op: 'list' } } });
    if (receipt.status === 'completed') return { ready: true };
    return { ready: false, last: receipt.error?.message ?? receipt.status, permanent: receipt.error?.retryable === false };
  } catch (error) { return { ready: false, last: error.message }; }
}

export async function chromeWitness({ ctx }) {
  assert.equal(process.platform, 'linux', 'Installed Chrome process witness requires Linux CI');
  const profileRoot = join(ctx.state, 'browser-profiles');
  const profiles = await readdir(profileRoot);
  const processList = execFileSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8', maxBuffer: 2_097_152 });
  assert(profiles.some(profile => processList.split('\n').some(line =>
    /\/google\/chrome\/chrome\s/.test(line) && line.includes('--user-data-dir=' + join(profileRoot, profile, 'chrome')))),
  'Installed Google Chrome was not running with the test-owned OM profile');
}
