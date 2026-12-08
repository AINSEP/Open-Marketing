import assert from 'node:assert/strict';
import { prompt } from './chat.mjs';
import { query } from './evidence.mjs';

const base = '/api/addons/v1/integrations/oauth';

export async function higgsfieldConnect({ ctx }) {
  const before = await prompt({ ctx, step: { text: 'Check the hosted fixture model inventory before I sign in.' } });
  await callback({ ctx });
  const after = await prompt({ ctx, step: { text: 'Use the same chat to rediscover the synthetic still-image model.' } });
  assert.equal(after.conversationId, before.conversationId, 'Connection rediscovery opened a different chat');
  const image = after.calls.find(({ name }) => name.endsWith('_models_explore'));
  assert.equal(image?.result?.status, 'completed', 'The same chat could not read image model entitlements');
  assert(JSON.stringify(image.result.output).includes('Synthetic still-image model'), 'Hosted fixture result was not returned');
  assert.equal(query({ db: ctx.files.db, sql: 'SELECT COUNT(*) AS count FROM om_assistant_runs' })[0].count, 2);
}

async function callback({ ctx }) {
  const startup = await ctx.api({ path: base + '/start', body: { pluginId: 'higgsfield-media' } });
  assert.equal(startup.status, 'completed', 'Hosted fixture did not issue a sign-in challenge');
  const { authorizationUrl, transactionId } = startup.output;
  const state = new URL(authorizationUrl).searchParams.get('state');
  assert(state, 'Hosted fixture authorization was not bound to state');
  const { page, origin } = ctx.session;
  const callbackUrl = new URL(base + '/callback', origin);
  callbackUrl.search = new URLSearchParams({ state, code: 'fixture-code' }).toString();
  const other = await page.context().newPage();
  try {
    const response = await other.goto(callbackUrl.href);
    assert.equal(response.status(), 200, 'Hosted fixture callback was not accepted');
  } finally { await other.close(); }
  const status = await ctx.api({ path: base + '/status?transactionId=' + encodeURIComponent(transactionId) });
  assert.equal(status.status, 'complete', 'Hosted fixture callback did not save the connection');
}
