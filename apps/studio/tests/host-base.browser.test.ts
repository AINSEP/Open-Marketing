import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';

const binary = process.env.OM_STUDIO_CSS_BROWSER ?? chromium.executablePath();
const root = fileURLToPath(new URL('..', import.meta.url));
const html = `<!doctype html><html style="--jini-radius-sm: 12px">
  <link rel="stylesheet" href="/src/styles.css">
  <style>@layer jini-plugin { :where(.x button) { border-radius: 999px } }</style>
  <h1 tabindex="-1">Studio</h1>
  <div class="x"><button>Plugin button</button></div>
  <button>Studio button</button></html>`;

it.skipIf(!existsSync(binary))('lets zero-specificity plugin CSS override the host button defaults', async () => {
  const server = await createServer({
    root, server: { host: '127.0.0.1', port: 0 }, configFile: false, optimizeDeps: { noDiscovery: true },
  });
  try {
    await server.listen();
    const browser = await chromium.launch({ executablePath: binary });
    try {
      const page = await browser.newPage();
      await page.route('**/host-base-fixture', route => route.fulfill({ contentType: 'text/html', body: html }));
      await page.goto(server.resolvedUrls!.local[0] + 'host-base-fixture');
      expect(await page.locator('html').evaluate(root => getComputedStyle(root).overflow)).toBe('hidden');
      const heading = page.getByRole('heading', { name: 'Studio' });
      await heading.focus();
      expect(await heading.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('none');
      const studio = page.getByRole('button', { name: 'Studio button' });
      expect(await studio.evaluate(button => getComputedStyle(button).borderRadius)).toBe('12px');
      const plugin = page.getByRole('button', { name: 'Plugin button' });
      expect(await plugin.evaluate(button => getComputedStyle(button).borderRadius)).toBe('999px');
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 30_000);
