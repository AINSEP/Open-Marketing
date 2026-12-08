import assert from 'node:assert/strict';
import { until } from './environment.mjs';
import { openChat, prompt } from './chat.mjs';
import { ownerHandoff } from './journeys.mjs';
import { replySelector } from './demo-witness.mjs';

export async function fixtureSubmission({ ctx, path }) {
  const posts = ctx.sites.contacts.filter(contact => contact.method === 'POST');
  assert.deepEqual(posts, [{ site: 'Browser Trust', method: 'POST', path, accepted: true, refused: false }],
    'Expected one approved fixture session issuance');
}

export async function handoffRun({ ctx }) {
  const work = prompt({ ctx, step: { text: 'Read the local fixture sign-in page. I will complete the challenge if you hand it over.' } });
  await Promise.all([work, releaseHandedTab({ ctx })]);
}

async function releaseHandedTab({ ctx }) {
  const { page } = ctx.session;
  await until({ label: 'owner has the fixture tab', check: async () => {
    const { tabs } = await ctx.api({ path: '/api/browser/state' });
    return tabs.some(({ controller, origin }) => controller === 'user' && origin === ctx.sites.origin);
  } });
  const assistant = page.getByLabel('Assistant', { exact: true });
  await assistant.getByRole('link', { name: 'Fixture sign in', exact: true }).waitFor();
  await ownerHandoff({ ctx, path: '/sign-in' });
}

export async function newChat({ page }) {
  await openChat({ page });
  await page.getByRole('button', { name: 'Chat history', exact: true }).click();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.locator(replySelector).first().waitFor({ state: 'detached' });
}

async function saveBackend({ page }) {
  const save = page.getByRole('button', { name: 'Save browser settings', exact: true });
  const [reply] = await Promise.all([backendSaveResponse({ page }), save.click()]);
  assert.equal(reply.status(), 200, 'Backend settings did not save');
  assert.equal(reply.request().postDataJSON().backendPluginId, 'browser-playwright', 'Studio saved the stale backend selection');
}

/** @param {{ page: import('playwright-core').Page }} required */
function backendSaveResponse({ page }) {
  return page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/browser/backend');
}

export async function backendFallback({ ctx }) {
  /** @type {import('playwright-core').Page} */
  const page = ctx.session.page;
  const list = Promise.withResolvers();
  const inventory = '**/api/browser/backends';
  await page.route(inventory, async route => { await list.promise; await route.continue(); });
  try {
    await page.getByRole('link', { name: 'Browser', exact: true }).click();
    const choice = page.getByLabel('Backend', { exact: true });
    await choice.waitFor();
    assert.equal(await choice.inputValue(), 'browser-playwright', 'Active Chrome disappeared while loading choices');
    await choice.locator('option:checked').filter({ hasText: /Chrome/i }).waitFor({ state: 'attached' });
    list.resolve();
    const link = page.getByRole('link', { name: 'Install AINSEP', exact: true });
    await link.waitFor();
    assert.match(await link.getAttribute('href'), /^https:\/\/github\.com\/AINSEP\/ainsep-in-browsers#install-in-chrome$/);
    await choice.selectOption('ainsep-browser');
    await choice.selectOption('browser-playwright');
    await saveBackend({ page });
    await until({ label: 'latest backend selection', check: async () => {
      const { settings } = await ctx.api({ path: '/api/browser/state' });
      return settings.backendPluginId === 'browser-playwright';
    } });
    await page.reload();
    await choice.waitFor();
    assert.equal(await choice.inputValue(), 'browser-playwright');
  } finally {
    list.resolve();
    await page.unroute(inventory);
  }
}
