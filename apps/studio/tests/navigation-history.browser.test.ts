import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
/** Studio serves clean paths; an old #route link lands on its path. */
function at(required: { url: string }): string { const url = new URL(required.url); return url.pathname + url.hash; }
const executablePath = process.env.OM_STUDIO_NAVIGATION_BROWSER ?? chromium.executablePath();

it.each([
  { hash: '', path: '/', title: 'Dashboard' },
  { hash: '#/ai-agents', path: '/ai-agents', title: 'AI Agents' },
])('restores $title on Back and Playground on Forward', async ({ hash, path, title }) => {
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, configFile: false });
  try {
    await server.listen();
    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage();
      const initialHeading = page.getByRole('heading', { level: 1, name: title, exact: true });
      const playgroundHeading = page.getByRole('heading', { level: 1, name: 'Playground', exact: true });

      await page.goto(server.resolvedUrls!.local[0] + hash);
      await initialHeading.waitFor();
      expect(at({ url: page.url() })).toBe(path);

      await page.getByRole('link', { name: 'Playground', exact: true }).click();
      await playgroundHeading.waitFor();
      expect(at({ url: page.url() })).toBe('/playground');

      await page.goBack();
      expect(at({ url: page.url() })).toBe(path);
      await initialHeading.waitFor({ timeout: 5000 });

      await page.goForward();
      expect(at({ url: page.url() })).toBe('/playground');
      await playgroundHeading.waitFor();
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 30_000);

it('retries a failed page import and reopens the same direct link', async () => {
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, configFile: false });
  try {
    await server.listen();
    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage();
      const chunk = /\/src\/pages\/playground\/index\.(?:js|ts)(?:\?|$)/;
      await page.route(chunk, route => route.abort(), { times: 1 });
      await page.goto(new URL('/playground', server.resolvedUrls!.local[0]).href);
      const retry = page.getByRole('button', { name: 'Reload', exact: true });
      await retry.click({ timeout: 10_000 });
      await page.getByRole('region', { name: 'Playground canvas' }).waitFor({ timeout: 10_000 });
      expect(at({ url: page.url() })).toBe('/playground');
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 30_000);
