import assert from 'node:assert/strict';
import { checkCanary } from '../connection-witness.mjs';
import { until } from '../environment.mjs';

// Joined at run time so no scanner reads the source as a real key.
const fixtureKey = ['made', 'up', 'cli', 'provider', 'key', 'never', 'live'].join('-');

/** Test-side owner only. Match the CLI key card and never type into chat. */
async function submitFixtureKey({ page }) {
  const card = await until({ label: 'private CLI key frame', timeout: 30000, async check() {
    for (const frame of page.frames()) {
      if (frame.parentFrame() && await frame.getByRole('heading', { name: 'Save a Google Gemini key for OpenCode', exact: true }).count()) return frame;
    }
  } });
  const field = card.locator('input[name="key"]');
  assert.equal(await field.getAttribute('type'), 'password', 'Credential card must mask the fixture key');
  await field.fill(fixtureKey);
  await card.getByRole('button', { name: 'Save key', exact: true }).click();
}

/** Arm before the prompt that opens the card; check after it that the key went nowhere else. */
export async function exerciseCliKeyCard({ ctx, name }) {
  assert(!ctx.live && ctx.scenario.id === '73-clikey');
  if (name === 'arm-owner') {
    assert(!ctx.cliKeyCard, 'Fixture owner already armed');
    // Same exemption as the connection card: only the exact GET of Studio's card proxy.
    const proxy = 'http://localhost:' + new URL(ctx.session.origin).port + '/sandbox-proxy';
    await ctx.session.page.route(proxy, /** @param {import('playwright-core').Route} route */ route =>
      route.request().method() === 'GET' ? route.continue() : route.abort());
    ctx.cliKeyCard = submitFixtureKey(ctx.session).then(() => null, error => error);
    return;
  }
  if (name === 'check-saved') {
    await ctx.session.page.getByText('Your key is saved for OpenCode.', { exact: true }).first().waitFor();
    return checkSavedPage({ ctx });
  }
  assert.equal(name, 'check-owner');
  assert(ctx.cliKeyCard, 'Fixture owner was not armed');
  const failure = await ctx.cliKeyCard;
  if (failure) throw failure;
  await checkSavedPage({ ctx });
}

async function checkSavedPage({ ctx }) {
  await checkCanary({ ctx, value: fixtureKey });
  for (const frame of ctx.session.page.frames()) {
    assert(!(await frame.content()).includes(fixtureKey), 'Key in a frame');
    const fields = await frame.locator('input,textarea').evaluateAll(nodes => nodes.map(node => node.value));
    assert(!fields.some(value => value.includes(fixtureKey)), 'Key retained in a field');
  }
}
