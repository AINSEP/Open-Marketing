import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { createServer } from 'vite';
import { beforeAll, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
/** Studio serves clean paths; an old #route link lands on its path. */
function at(required: { url: string }): string { const url = new URL(required.url); return url.pathname + url.hash; }
const executablePath = process.env.OM_STUDIO_NAVIGATION_BROWSER ?? chromium.executablePath();

let browser: Browser;
let origin: string;

beforeAll(async () => {
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, configFile: false });
  try {
    await server.listen();
    browser = await chromium.launch({ executablePath });
    origin = server.resolvedUrls!.local[0];
  } catch (error) {
    await server.close();
    throw error;
  }
  return async () => {
    try { await browser.close(); }
    finally { await server.close(); }
  };
});

it.each([
  { hash: '', path: '/', title: 'Dashboard' },
  { hash: '#/ai-agents', path: '/ai-agents?tab=cli', title: 'AI Agents' },
])('restores $title on Back and Playground on Forward', async ({ hash, path, title }) => {
  const page = await browser.newPage();
  try {
    const initialHeading = page.getByRole('heading', { level: 1, name: title, exact: true });
    const playgroundHeading = page.getByRole('heading', { level: 1, name: 'Playground', exact: true });
    const initialUrl = new URL(path, origin).href;
    const playgroundUrl = new URL('/playground', origin).href;

    await page.goto(origin + hash, { waitUntil: 'commit' });
    // AI Agents replaces the legacy URL with its selected tab as it mounts.
    await page.waitForURL(initialUrl, { waitUntil: 'commit' });
    await initialHeading.waitFor();

    await page.getByRole('link', { name: 'Playground', exact: true }).click();
    await page.waitForURL(playgroundUrl, { waitUntil: 'commit' });
    await playgroundHeading.waitFor();

    // Studio traverses same-document history. Wait for each destination before continuing.
    await page.evaluate(() => window.history.back());
    await page.waitForURL(initialUrl, { waitUntil: 'commit' });
    await initialHeading.waitFor({ timeout: 5000 });

    await page.evaluate(() => window.history.forward());
    await page.waitForURL(playgroundUrl, { waitUntil: 'commit' });
    await playgroundHeading.waitFor();
  } finally { await page.close(); }
}, 30_000);

it('retries a failed page import and reopens the same direct link', async () => {
  const page = await browser.newPage();
  try {
    const chunk = /\/src\/pages\/playground\/index\.(?:js|ts)(?:\?|$)/;
    await page.route(chunk, route => route.abort(), { times: 1 });
    await page.goto(new URL('/playground', origin).href);
    const retry = page.getByRole('button', { name: 'Reload', exact: true });
    await retry.click({ timeout: 10_000 });
    await page.getByRole('region', { name: 'Playground canvas' }).waitFor({ timeout: 10_000 });
    expect(at({ url: page.url() })).toBe('/playground');
  } finally { await page.close(); }
}, 30_000);
