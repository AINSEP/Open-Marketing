import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const executablePath = process.env.OM_STUDIO_NAVIGATION_BROWSER ?? chromium.executablePath();

it.each([
  { hash: '', title: 'Dashboard' },
  { hash: '#/ai-agents', title: 'AI Agents' },
])('restores $title on Back and Playground on Forward', async ({ hash, title }) => {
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
      expect(new URL(page.url()).hash).toBe(hash);

      await page.getByRole('link', { name: 'Playground', exact: true }).click();
      await playgroundHeading.waitFor();
      expect(new URL(page.url()).hash).toBe('#playground');

      await page.goBack();
      expect(new URL(page.url()).hash).toBe(hash);
      await initialHeading.waitFor({ timeout: 5000 });

      await page.goForward();
      expect(new URL(page.url()).hash).toBe('#playground');
      await playgroundHeading.waitFor();
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 30_000);
