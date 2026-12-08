import assert from 'node:assert/strict';

const statusPath = '/api/addons/v1/integrations/oauth/status?pluginId=';

export async function connectMatrix({ ctx, missingClient, pluginId }) {
  const requested = missingClient ?? pluginId;
  const { page } = ctx.session;
  await page.getByRole('link', { name: 'Agent Plugins', exact: true }).click();
  const scope = page.getByRole('region', { name: 'Installed add-ons list', exact: true });
  const selected = requested ? ({ id }) => id === requested : ({ id }) => id !== 'google-workspace';
  const catalog = ctx.manifests.filter(({ id, credentialCards }) => credentialCards.length && selected({ id }));
  assert(catalog.length, 'Credential manifest inventory has no matching entries');
  for (let offset = 0; offset < catalog.length; offset += 8) {
    const group = catalog.slice(offset, offset + 8);
    for (const { id, credentialCards } of group) await inspectConnection({ ctx, scope, id, credentialCards, missingClient: id === missingClient });
  }
}

async function inspectConnection({ ctx, scope, id, credentialCards, missingClient }) {
  const status = await ctx.api({ path: statusPath + id }).catch(error => {
    throw new Error('Connection status for ' + id + ': ' + error.message, { cause: error });
  });
  // Search the real package list by stable identity; owner-visible assertions use the manifest copy.
  await scope.getByRole('searchbox').fill(id);
  const portal = scope.locator('[data-agent-element="integration-connect"][data-addon-id=' + JSON.stringify(id) + ']');
  await portal.click();
  const row = portal.locator('xpath=ancestor::li[1]');
  for (const card of credentialCards) await titledSetup({ row, card, status });
  assert(!('tabId' in status), 'Connection status exposed an internal tab ID');
  if (missingClient) await blockedOAuth({ row, status });
}

async function titledSetup({ row, card, status }) {
  const projected = status.credentialCards.find(({ target }) => target === card.target);
  assert(projected?.title && projected.intro, 'No titled setup step for ' + card.target);
  const article = row.getByRole('article', { name: projected.label, exact: true });
  await article.getByRole('heading', { name: projected.title, exact: true }).waitFor();
  await article.getByText(projected.intro, { exact: true }).waitFor();
  const help = article.getByRole('link', { name: projected.helpLabel, exact: true });
  assert.equal(await help.getAttribute('href'), projected.helpUrl, 'Portal help does not match the installed manifest');
}

async function blockedOAuth({ row, status }) {
  assert.equal(status.configured, false, 'Missing-client fixture unexpectedly has a configured client');
  const signin = row.getByRole('button', { name: /^Sign in with / });
  await signin.waitFor();
  assert(await signin.isDisabled(), 'Missing client did not block OAuth sign-in');
  assert.equal(await row.getByRole('link', { name: /^Continue to / }).count(), 0, 'Missing client produced an OAuth redirect');
}
