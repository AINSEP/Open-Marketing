import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';

const binary = process.env.OM_STUDIO_SIDEBAR_BROWSER ?? chromium.executablePath();
const root = fileURLToPath(new URL('..', import.meta.url));
const links = Array.from({ length: 60 }, (_, index) => `<li><a class="nav-link" href="#">Link ${index}</a></li>`).join('');
const html = `<!doctype html><html data-admin-theme="modernist" data-color-scheme="light"><head><link rel="stylesheet" href="/src/styles.css"></head><body>
  <div class="shell" data-chat-open="false" data-rail="false">
    <nav id="studio-sidebar" class="sidebar">
      <div class="sidebar-inner">
        <a class="brand" href="#">Open Marketing</a>
        <div class="nav-groups"><ul class="nav-links nav-top">${links}</ul></div>
        <div class="sidebar-footer"><div class="connection"><span class="status-dot"></span><span>Connected</span></div>
          <button class="rail-toggle" type="button">Toggle</button></div>
      </div>
    </nav>
    <main class="workspace-main">Canvas</main>
  </div>
</body></html>`;

it.skipIf(!existsSync(binary))('keeps the rail toggle pinned to the viewport while the navigation scrolls', async () => {
  const server = await createServer({
    root, server: { host: '127.0.0.1', port: 0 }, configFile: false, optimizeDeps: { noDiscovery: true },
  });
  try {
    await server.listen();
    const browser = await chromium.launch({ executablePath: binary });
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 300 } });
      await page.route('**/sidebar-fixture', route => route.fulfill({ contentType: 'text/html', body: html }));
      await page.goto(server.resolvedUrls!.local[0] + 'sidebar-fixture');
      const groups = page.locator('.nav-groups');
      expect(await groups.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
      const toggle = page.locator('.rail-toggle');
      const before = await toggle.boundingBox();
      expect(before).not.toBeNull();
      expect(before!.y).toBeGreaterThanOrEqual(0);
      expect(before!.y + before!.height).toBeLessThanOrEqual(300);
      await page.addStyleTag({ content: '.sidebar .nav-groups { overflow: clip }' });
      const lastLink = groups.getByRole('link').last();
      const lastLinkIsVisible = () => lastLink.evaluate(link => {
        const bounds = link.getBoundingClientRect();
        const viewport = link.closest('.nav-groups')!.getBoundingClientRect();
        return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom;
      });
      expect(await lastLinkIsVisible()).toBe(false);
      await groups.hover();
      await page.mouse.wheel(0, await groups.evaluate(element => element.scrollHeight));
      await expect.poll(() => groups.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
      await expect.poll(lastLinkIsVisible).toBe(true);
      const after = await toggle.boundingBox();
      expect(after!.y).toBeCloseTo(before!.y, 0);
      expect(await page.locator('.sidebar-inner').evaluate(element => getComputedStyle(element).overflowY)).toBe('hidden');
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 30_000);
