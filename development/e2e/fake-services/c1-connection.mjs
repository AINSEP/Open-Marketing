import assert from 'node:assert/strict';
import { checkCanary } from '../connection-witness.mjs';
import { until } from '../environment.mjs';

const fixtureToken = 'EAAFixtureSecureCardCanary0123456789FixtureSecureCardCanary0123456789';

/** Test-side owner only. Match the named private surface and never type into chat. */
async function submitFixtureToken({ page }) {
  const card = await until({ label: 'private Connect Meta frame', timeout: 30000, async check() {
    for (const frame of page.frames()) {
      if (frame.parentFrame() && await frame.getByRole('heading', { name: 'Connect Meta', exact: true }).count()) return frame;
    }
  } });
  const button = card.getByRole('button', { name: 'Save and enable plugin', exact: true });
  const field = card.locator('input[name="token"]');
  assert.equal(await field.getAttribute('type'), 'password', 'Credential card must mask the fixture token');
  await field.fill(fixtureToken);
  await button.click();
}

export async function exerciseConnectionCard({ ctx, name }) {
  assert(!ctx.live && ctx.scenario.id === '71-connection');
  if (name === 'arm-owner') {
    assert(!ctx.c1Connection, 'Fixture owner already armed');
    // Studio's existing proxy is on the same loopback port, with a separate origin for the card.
    // Only this exact GET is exempted from the fixture lane's renderer network guard.
    const proxy = 'http://localhost:' + new URL(ctx.session.origin).port + '/sandbox-proxy';
    await ctx.session.page.route(proxy, /** @param {import('playwright-core').Route} route */ route =>
      route.request().method() === 'GET' ? route.continue() : route.abort());
    ctx.c1Connection = submitFixtureToken(ctx.session).then(() => null, error => error);
    return;
  }
  assert.equal(name, 'check-owner');
  assert(ctx.c1Connection, 'Fixture owner was not armed');
  const failure = await ctx.c1Connection;
  if (failure) throw failure;
  await checkCanary({ ctx, value: fixtureToken });
}
