import assert from 'node:assert/strict';
import { until } from './environment.mjs';
import { openChat, prompt } from './chat.mjs';
import { ownerHandoff } from './journeys.mjs';
import { runRecords } from './evidence.mjs';
import { replySelector } from './demo-witness.mjs';

export async function fixtureSubmission({ ctx, path }) {
  const posts = ctx.sites.contacts.filter(({ method }) => method === 'POST');
  assert.deepEqual(posts, [{ site: 'Browser Trust', method: 'POST', path, accepted: true, refused: false }],
    'Expected one approved fixture session issuance');
}

export async function handoffRun({ ctx }) {
  const work = prompt({ ctx, step: { text: 'Read the local fixture sign-in page. I will complete the challenge if you hand it over.' } });
  const [, titled] = await Promise.all([work, releaseHandedTab({ ctx })]);
  assert(titled, 'Chat did not show the titled fixture sign-in link');
}

async function releaseHandedTab({ ctx }) {
  const { page } = ctx.session;
  await until({ label: 'owner has the fixture tab', check: async () => {
    const { tabs } = await ctx.api({ path: '/api/browser/state' });
    return tabs.some(({ controller, origin }) => controller === 'user' && origin === ctx.sites.origin);
  } });
  const assistant = page.getByLabel('Assistant', { exact: true });
  // The model's durable handback poll also has a deadline. Leave it time to see the owner complete the tab.
  const link = assistant.getByRole('link', { name: 'Fixture sign in', exact: true });
  const titled = await link.waitFor({ timeout: 5_000 })
    .then(() => true, ({ name }) => {
      assert.equal(name, 'TimeoutError', 'Unexpected titled-link locator failure');
      return false;
    });
  // The titled link must lead to the handed-over tab in Browser, not just name it.
  if (titled) assert.match(await link.getAttribute('href') ?? '', /^\/browser\?handoff=./, 'Titled link does not open the handed-over tab');
  await ownerHandoff({ ctx, path: '/sign-in' });
  return titled;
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
  assert.equal(reply.request().postDataJSON().input.backendPluginId, 'browser-playwright', 'Studio saved the stale backend selection');
}

/** @param {{ page: import('playwright-core').Page }} required */
function backendSaveResponse({ page }) {
  return page.waitForResponse(response => {
    const request = response.request();
    return request.method() === 'POST' && new URL(response.url()).pathname === '/api/tools/call' &&
      request.postDataJSON()?.name === 'om_browser_settings' && request.postDataJSON()?.input?.op === 'set_backend';
  });
}

export async function backendFallback({ ctx }) {
  /** @type {import('playwright-core').Page} */
  const page = ctx.session.page;
  const list = Promise.withResolvers();
  const inventory = '**/api/browser/backends';
  await page.route(inventory, async route => { await list.promise; await route.continue(); });
  try {
    await page.getByRole('link', { name: 'Browser', exact: true }).click();
    const choice = page.getByRole('combobox', { name: 'Backend', exact: true });
    await choice.getByText(/Chrome/i).waitFor();
    list.resolve();
    const link = page.getByRole('link', { name: 'Install AINSEP', exact: true });
    await link.waitFor();
    assert.match(await link.getAttribute('href'), /^https:\/\/github\.com\/AINSEP\/ainsep-in-browsers#install-in-chrome$/);
    await chooseBackend({ page, choice, name: /Your browser.*AINSEP/i });
    await chooseBackend({ page, choice, name: /Open Marketing Chrome/i });
    await saveBackend({ page });
    await until({ label: 'latest backend selection', check: async () => {
      const { settings } = await ctx.api({ path: '/api/browser/state' });
      return settings.backendPluginId === 'browser-playwright';
    } });
    await page.reload();
    await choice.getByText(/Chrome/i).waitFor();
  } finally {
    list.resolve();
    await page.unroute(inventory);
  }
}

async function chooseBackend({ page, choice, name }) {
  await choice.click();
  await page.getByRole('option', { name }).click();
}

export async function taskTabIsolation({ ctx }) {
  const current = runRecords({ db: ctx.files.db }).at(-1);
  const { result } = current.calls.find(({ name, input }) => name === 'om_browser_tabs' && input.op === 'list') ?? {};
  assert.equal(result?.status, 'completed', 'Fresh chat did not list its tabs');
  const titles = result.output.tabs.map(({ title }) => title);
  assert(titles.includes('Second marketing task'), 'Fresh chat did not list its own tab by title');
  assert(!titles.includes('First marketing task'), 'Fresh chat was offered the previous task tab');
}
