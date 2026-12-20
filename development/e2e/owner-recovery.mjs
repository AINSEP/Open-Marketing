import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { restrictPages } from './web.mjs';

export async function loginRecovery({ ctx }) {
  const browser = await chromium.launch({ env: ctx.env, executablePath: ctx.env.OM_E2E_CHROMIUM });
  try {
    const other = await browser.newContext();
    await restrictPages({ context: other, origin: ctx.session.origin });
    const page = await other.newPage();
    await refusedLink({ page, link: ctx.session.bootstrap });
    await ctx.session.close();
    ctx.session = await ctx.launch({ deferBootstrap: true });
    await other.close();
    const fresh = await browser.newContext();
    await restrictPages({ context: fresh, origin: ctx.session.origin });
    const recovered = await fresh.newPage();
    const accepted = await recovered.goto(ctx.session.bootstrap);
    assert.equal(accepted?.status(), 200, 'A fresh sign-in link did not open Studio');
    await recovered.getByRole('navigation', { name: 'Features', exact: true }).waitFor();
  } finally {
    await browser.close();
  }
}

async function refusedLink({ page, link }) {
  const refused = await page.goto(link);
  assert.equal(refused?.status(), 401, 'A consumed sign-in link opened in a second profile');
  const headers = refused.headers();
  assert.match(headers['content-type'], /^text\/html\b/i, 'The recovery page returned JSON instead of HTML');
  assert.equal(headers['set-cookie'], undefined, 'A reused sign-in link issued a new cookie');
  await page.getByRole('heading', { name: 'Get a new sign-in link', exact: true }).waitFor();
  const token = new URL(link).searchParams.get('token');
  assert(token && !(await page.locator('body').innerText()).includes(token), 'Recovery echoed the expired sign-in token');
}
