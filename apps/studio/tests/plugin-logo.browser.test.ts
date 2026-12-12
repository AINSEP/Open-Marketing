import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const binary = process.env.OM_STUDIO_LOGO_BROWSER ?? chromium.executablePath();
const assetRoute = '/api/addons/v1/integrations/credential-asset';
const fixturePath = '/plugin-logo-fixture';
const html = '<!doctype html><div id="root"></div><script type="module" src="/tests/support/plugin-logo-browser.ts"></script>';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jG1sAAAAASUVORK5CYII=', 'base64');

async function observeLogoRequests({ page, origin }: { page: Page; origin: string }) {
  const requests: string[] = [];
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.resourceType() === 'image' || url.origin !== origin) requests.push(url.href);
    if (url.origin !== origin) return route.abort();
    if (url.pathname === fixturePath) return route.fulfill({ contentType: 'text/html', body: html });
    if (url.pathname !== assetRoute) return route.continue();
    if (url.searchParams.get('pluginId') === 'valid-logo') return route.fulfill({ contentType: 'image/png', body: png });
    return route.fulfill({ status: 404 });
  });
  return requests;
}

it.skipIf(!existsSync(binary))('loads only same-origin PNGs and makes no fallback image request', async () => {
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, hmr: false }, configFile: false });
  try {
    await server.listen();
    const url = server.resolvedUrls?.local[0];
    if (!url) throw new Error('Missing Vite fixture address');
    const { origin } = new URL(url);
    const browser = await chromium.launch({ executablePath: binary });
    try {
      const page = await browser.newPage();
      const requests = await observeLogoRequests({ page, origin });
      await page.goto(origin + fixturePath);
      await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.plugin-logo img')?.naturalWidth === 1);
      for (const name of ['NW', 'AL', 'EL']) await page.getByText(name, { exact: true }).waitFor();
      expect(requests.sort()).toEqual([
        origin + assetRoute + '?pluginId=broken-logo&digest=' + 'b'.repeat(64),
        origin + assetRoute + '?pluginId=valid-logo&digest=' + 'a'.repeat(64),
      ]);
      expect(await page.locator('.plugin-logo img').count()).toBe(1);
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 30_000);
