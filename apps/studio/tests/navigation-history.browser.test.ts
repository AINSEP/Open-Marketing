import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const executablePath = process.env.OM_STUDIO_NAVIGATION_BROWSER ?? chromium.executablePath();

it.each([
  { path: '', title: 'Dashboard' },
  { path: 'ai-agents', title: 'AI Agents' },
])('restores $title on Back and Playground on Forward', async ({ path, title }) => {
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, configFile: false });
  try {
    await server.listen();
    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage();
      const initialHeading = page.getByRole('heading', { level: 1, name: title, exact: true });
      const playgroundHeading = page.getByRole('heading', { level: 1, name: 'Playground', exact: true });

      await page.goto(server.resolvedUrls!.local[0] + path);
      await initialHeading.waitFor();
      expect(new URL(page.url()).pathname).toBe('/' + path);

      await page.getByRole('link', { name: 'Playground', exact: true }).click();
      await playgroundHeading.waitFor();
      expect(new URL(page.url()).pathname).toBe('/playground')
      expect(new URL(page.url()).hash).toBe('');

      await page.goBack();
      expect(new URL(page.url()).pathname).toBe('/' + path);
      await initialHeading.waitFor({ timeout: 5000 });

      await page.goForward();
      expect(new URL(page.url()).pathname).toBe('/playground')
      expect(new URL(page.url()).hash).toBe('');
      await playgroundHeading.waitFor();
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 30_000);

it('replaces a legacy bookmark and preserves the native skip link', async () => {
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, configFile: false });
  try {
    await server.listen();
    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage();
      await page.goto(server.resolvedUrls!.local[0] + '#/chat');
      expect(new URL(page.url()).pathname).toBe('/chat');
      expect(new URL(page.url()).hash).toBe('');
      const skip = page.getByRole('link', { name: 'Skip to workspace canvas' });
      await skip.focus();
      await skip.press('Enter');
      await page.waitForURL('**/chat#workspace-canvas');
      expect(new URL(page.url()).hash).toBe('#workspace-canvas');
      expect(await page.locator('#workspace-canvas').evaluate(element => element === document.activeElement)).toBe(true);
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 30_000);
