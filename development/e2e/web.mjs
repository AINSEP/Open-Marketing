import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { performance } from 'node:perf_hooks';
import { recordStartup } from './startup-timing.mjs';
import { chromium } from 'playwright-core';
import { infra, logTail, loopback, ownedChild, root } from './environment.mjs';

const viewport = { width: 1440, height: 900 };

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
      headless: !headed, slowMo: headed ? 500 : 0, executablePath: env.OM_E2E_CHROMIUM,
      viewport, serviceWorkers: 'block' });
    const since = performance.now();
    owned = startServer({ env, log });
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

function startServer({ env, log }) {
  // Resolve Playwright's installed browser before the server inherits an empty scratch cache.
  const serverEnv = { ...env, OM_E2E_CHROMIUM: env.OM_E2E_CHROMIUM ?? chromium.executablePath() };
  return ownedChild({ executable: env.OM_NODE_EXECUTABLE, args: [env.OM_SERVER_ENTRY], cwd: root, env: serverEnv, stdout: 'pipe', log });
}

export async function openBatchWeb({ isolated }, { headed = false } = {}) {
  const { env, log } = isolated;
  const chromiumServer = await chromium.launchServer({ host: '127.0.0.1', env,
    wsPath: '/' + randomBytes(32).toString('hex'),
    executablePath: env.OM_E2E_CHROMIUM, headless: !headed, timeout: 30_000 });
  try {
    const browser = await chromium.connect(chromiumServer.wsEndpoint(), { slowMo: headed ? 500 : 0, timeout: 30_000 });
    const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
    const page = await context.newPage();
    const browserVersion = browser.version();
    env.OM_E2E_BROWSER_WS = chromiumServer.wsEndpoint();
    const server = caseServer({ env, log });
    return {
      async open() {
        const url = await server.start();
        const refusals = await restrictPages({ context, origin: url.origin });
        await navigateBootstrap({ page, url });
        return { page, browser, origin: url.origin, bootstrap: url.href, refusals, headed, browserVersion, close: server.stop };
      },
      async reset() {
        await server.stop();
        const origin = server.origin();
        if (origin) await resetPage({ context, page, origin });
      },
      stop: server.stop,
      async close() {
        try { await server.stop(); } finally { await chromiumServer.close(); }
      },
    };
  } catch (error) {
    await chromiumServer.close();
    throw error;
  }
}

function caseServer({ env, log }) {
  let owned, origin, shutdownError;
  return {
    origin: () => origin,
    async start() {
      assert(!owned && !shutdownError, 'The previous fixture server did not stop cleanly');
      owned = startServer({ env, log });
      const url = await studioReady({ ...owned, log });
      loopback({ address: url.href, port: Number(env.OM_PORT) });
      origin = url.origin;
      env.OM_PORT = url.port;
      return url;
    },
    async stop() {
      if (shutdownError) throw shutdownError;
      if (!owned) return;
      const stopped = await owned.stop();
      owned = undefined;
      if (stopped.code === 0) return;
      shutdownError = infra({ message: 'Fixture server did not exit cleanly' });
      throw shutdownError;
    },
  };
}

/** @param {{ context: import('playwright-core').BrowserContext, page: import('playwright-core').Page, origin: string }} required */
async function resetPage({ context, page, origin }) {
  assert(origin && new URL(page.url()).origin === origin, 'Studio page left the batch origin');
  await Promise.all(context.pages().filter(tab => tab !== page).map(tab => tab.close()));
  await page.evaluate(() => sessionStorage.clear());
  await page.goto('about:blank', { timeout: 10_000 });
  await page.unrouteAll({ behavior: 'wait' });
  await context.unrouteAll({ behavior: 'wait' });
  const cdp = await context.newCDPSession(page);
  try {
    await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
    await cdp.send('Network.clearBrowserCache');
  } finally { await cdp.detach(); }
  await context.clearCookies();
  await page.setViewportSize(viewport);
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
