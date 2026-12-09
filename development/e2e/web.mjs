import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { performance } from 'node:perf_hooks';
import { recordStartup } from './startup-timing.mjs';
import { chromium } from 'playwright-core';
import { infra, logTail, loopback, ownedChild, root } from './environment.mjs';

function studioReady({ child, exited, log }) {
  const output = createInterface({ input: child.stdout });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => void fail({ message: 'Fixture server readiness timed out' }), 120_000);
    let settled = false;
    function finish({ url, error }) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      output.close();
      child.stdout.resume();
      if (error) reject(error);
      else resolve(url);
    }
    async function fail({ message, cause }) {
      if (settled) return;
      const tail = await logTail({ path: log });
      finish({ error: infra({ message, cause: cause ?? (tail || undefined) }) });
    }
    output.on('line', line => {
      if (!line.startsWith('OM_READY ')) return;
      try { finish({ url: loopback({ address: JSON.parse(line.slice(9)).studioUrl }) }); }
      catch (error) { void fail({ message: 'Invalid OM_READY message', cause: error }); }
    });
    void exited.then(() => fail({ message: 'Fixture server exited before readiness' }));
  });
}

export async function openWeb({ env, base, log, headed = false, deferBootstrap = false, timeStartup = false }) {
  let context, owned;
  try {
    // Have the isolated browser ready before the server issues its short-lived one-use sign-in.
    context = await chromium.launchPersistentContext(join(base, 'chromium'), { env, timeout: 30_000,
      headless: !headed, slowMo: headed ? 500 : 0,
      viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    const since = performance.now();
    owned = ownedChild({ executable: env.OM_NODE_EXECUTABLE, args: [env.OM_SERVER_ENTRY], cwd: root, env, stdout: 'pipe', log });
    const url = await studioReady({ ...owned, log });
    const serverMs = performance.now() - since;
    const page = context.pages()[0];
    const refusals = await restrictPages({ context, origin: url.origin });
    if (timeStartup) page.setDefaultTimeout(30_000);
    const timing = timeStartup ? beginTiming({ page, origin: url.origin, serverMs }) : undefined;
    if (!deferBootstrap) await navigateBootstrap({ page, url, timeStartup });
    if (headed) await page.bringToFront();
    const browserVersion = (await page.evaluate(() => navigator.userAgent)).match(/Chrome\/([\d.]+)/)?.[1];
    return { page, timing, origin: url.origin, bootstrap: url.href, refusals, headed, browserVersion, async close() {
      try { await context.close(); } finally { await owned.stop(); }
    } };
  } catch (error) {
    try { await context?.close(); } finally { await owned?.stop(); }
    throw error.infrastructure ? error : infra({ message: 'Web launch or Studio bootstrap failed', cause: error });
  }
}

async function navigateBootstrap({ page, url, timeStartup }) {
  const response = await page.goto(url.href, { waitUntil: timeStartup ? 'commit' : 'load' });
  if (response?.status() === 401) throw infra({ message: 'Fixture one-use Studio sign-in was refused before the scenario' });
}

/** @param {{ context: import('playwright-core').BrowserContext, origin: string, fixtureOrigins?: string[] }} required */
export async function restrictPages({ context, origin, fixtureOrigins = [] }) {
  const refusals = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin || (fixtureOrigins.includes(url.origin) && route.request().method() === 'GET')) return route.continue();
    refusals.push({ origin: url.origin, method: route.request().method() });
    return route.abort();
  });
  return refusals;
}

function beginTiming({ page, origin, serverMs }) {
  const timing = recordStartup({ page, origin, requestBudget: () => 30_000,
    ignoreRequest: ({ url }) => url.pathname === '/api/frontend-sessions/stream' });
  timing.observe({ name: 'server ready', budgetMs: 60_000, ms: serverMs });
  return timing;
}
