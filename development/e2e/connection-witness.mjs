import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { keysDialog } from './journeys.mjs';
import { runRecords } from './evidence.mjs';
import { portalCanary } from './fake-services/browser-trust.mjs';
import { until } from './environment.mjs';

const base = '/api/addons/v1/integrations';
const toolPath = '/api/tools/call';
const secretPath = base + '/plugin-secret';
const missingClient = ['meta-ads', 'google-ads', 'linkedin-ads'];
const canary = 'om-fixture-canary-' + 'private'.repeat(7);

export async function connectMatrix({ ctx }) {
  const catalog = ctx.manifests.filter(({ credentialCards }) => credentialCards.length);
  assert(catalog.length >= 8, 'Credential manifest inventory is unexpectedly empty');
  for (let offset = 0; offset < catalog.length; offset += 8)
    await Promise.all(catalog.slice(offset, offset + 8).map(({ ...item }) => inspectConnection({ ctx, item })));
  for (const pluginId of missingClient) {
    assert(catalog.some(({ id }) => id === pluginId), 'Missing-client variant is absent from credential inventory');
    await rejectMissingClient({ ctx, pluginId });
  }
}

async function inspectConnection({ ctx, item }) {
  const status = await ctx.api({ path: base + '/oauth/status?pluginId=' + item.id });
  for (const card of item.credentialCards) {
    const projected = status.credentialCards.find(({ target }) => target === card.target);
    assert(projected?.title && projected.intro, 'No titled setup step for ' + item.id + '/' + card.target);
    const handoff = status.credentialSetupUrl ?? projected.helpUrl ?? projected.baseUrl;
    assert(projected.saveKind === 'oauth' || URL.canParse(handoff), 'Missing declared portal for ' + item.id);
  }
  assert(!('tabId' in status), 'Connection status exposed an internal tab ID');
}

async function rejectMissingClient({ ctx, pluginId }) {
  const status = await ctx.api({ path: base + '/oauth/status?pluginId=' + pluginId });
  assert.equal(status.configured, false, pluginId + ' unexpectedly has a configured client');
  const result = await dispatch({ ctx, name: 'integrations_oauth_start', pluginId, operationId: 'e2e-missing-' + pluginId }).catch(() => null);
  assert(!result?.output?.authorizationUrl && !result?.output?.transactionId,
    'Missing client started OAuth for ' + pluginId);
}

async function dispatch({ ctx, name, pluginId, operationId }) {
  return ctx.api({ path: toolPath, body: { name, input: { pluginId }, operationId } });
}

export async function secureClear({ ctx }) {
  const pluginId = 'microsoft-ads';
  const { page } = ctx.session;
  await page.getByRole('link', { name: 'Agent Plugins', exact: true }).click();
  const search = page.getByRole('region', { name: 'Installed add-ons list' }).getByRole('searchbox');
  await search.fill('Microsoft Ads');
  await page.getByRole('button', { name: 'Connect Microsoft Ads', exact: true }).click();
  const field = page.getByLabel('Developer token', { exact: true });
  assert.equal(await field.getAttribute('type'), 'password', 'Developer token is not masked');
  await field.fill(canary);
  await page.getByRole('button', { name: 'Save secret', exact: true }).click();
  await page.getByText('Secret configured', { exact: true }).waitFor();
  await readSecretStatus({ ctx, pluginId, configured: true });
  await clearWithReview({ ctx, pluginId });
  await page.getByRole('button', { name: 'Refresh secret status', exact: true }).click();
  await page.getByText('Secret not configured', { exact: true }).waitFor();
  await checkCanary({ ctx, value: canary });
}

async function readSecretStatus({ ctx, pluginId, configured }) {
  const status = await ctx.api({ path: secretPath + '?pluginId=' + pluginId });
  assert.equal(status.configured, configured, 'Incorrect verified secret badge');
  assert(!JSON.stringify(status).includes(canary), 'Verification exposed a credential');
}

async function clearWithReview({ ctx, pluginId }) {
  const operationId = 'e2e-clear-fixture-secret';
  const result = await dispatch({ ctx, name: 'integrations_plugin_secret_clear', pluginId, operationId });
  assert.equal(result.status, 'pending', 'Credential clear did not request exact review');
  const path = '/api/safety/approvals/' + encodeURIComponent(result.cardId);
  const review = await ctx.api({ path });
  assert.deepEqual(review.arguments, { tool: 'integrations_plugin_secret_clear', input: { pluginId } });
  await ctx.api({ path: path + '/answer', body: { cardId: review.cardId, operationId, argumentsDigest: review.argumentsDigest, choice: 'allow' } });
  await until({ label: 'credential clear readback', check: async () => !(await ctx.api({ path: secretPath + '?pluginId=' + pluginId })).configured });
}

export async function checkCanary({ ctx, value }) {
  assert(!(await ctx.session.page.content()).includes(value), 'Saved key leaked into Studio markup');
  for (const path of [ctx.files.db, ctx.files.db + '-wal', ctx.log, ctx.files.capture]) {
    const contents = await readFile(path).catch(({ code }) => {
      if (code !== 'ENOENT') throw new Error('Private evidence could not be checked');
      return Buffer.alloc(0);
    });
    assert(!contents.includes(value), 'Saved key leaked into persisted evidence');
  }
}

export async function keysUi({ ctx }) {
  const { page } = ctx.session;
  const modal = await keysDialog({ page });
  await modal.getByRole('heading', { name: 'Apple Ads', exact: true }).waitFor();
  assert.equal(await modal.getByRole('heading', { name: 'apple-search-ads', exact: true }).count(), 0, 'Keys dialog exposes the Apple Ads manifest ID');
  const form = modal.getByRole('region', { name: 'OpenAI API key', exact: true });
  const input = form.getByLabel('API key', { exact: true });
  const reveal = form.getByRole('button', { name: /show/i });
  await input.fill('sk-e2e-keyboard-' + 'fixture'.repeat(7));
  await reveal.focus();
  await page.keyboard.press('Enter');
  assert.equal(await input.getAttribute('type'), 'text', 'Keyboard did not reveal the fixture key');
  await page.keyboard.press('Enter');
  assert.equal(await input.getAttribute('type'), 'password', 'Keyboard did not restore the mask');
  await modal.getByRole('button', { name: 'Close API keys' }).click();
  /** @type {import('playwright-core').Locator} */
  const opener = page.getByRole('dialog', { name: 'Chat settings' }).getByRole('button', { name: 'API keys' });
  await until({ label: 'focus returned to API keys button', check: () => opener.evaluate(element => document.activeElement === element) });
}


export async function keyPortal({ ctx }) {
  const current = runRecords({ db: ctx.files.db }).at(-1);
  const open = current?.calls.find(({ name }) => name === 'om_browser_tabs');
  assert.equal(open?.result?.status, 'completed', 'The titled fixture portal did not open');
  const tab = open.result.output.tabs.find(({ title }) => title === 'Fixture key portal');
  assert(tab, 'The fixture portal was not titled');
  const path = base + '/oauth/status?pluginId=openai';
  const before = await ctx.api({ path });
  const count = before.connections.filter(({ status }) => status === 'saved').length;
  const operation = await ctx.api({ path: toolPath, body: { name: 'om_browser_capture_credential', operationId: 'fixture-key-portal',
    input: { pluginId: 'openai', tabId: tab.tabId, origin: ctx.sites.origin, field: 'token', element: { label: 'Fixture API key' } } } });
  assert.equal(operation.output?.saved, true, 'Sealed portal capture did not save the credential');
  const status = await ctx.api({ path });
  assert.equal(status.connections.filter(({ status }) => status === 'saved').length, count + 1, 'Verification did not find the sealed portal credential');
  assert(!JSON.stringify(current).includes(portalCanary), 'Portal credential leaked into the transcript or events');
  await checkCanary({ ctx, value: portalCanary });
}
