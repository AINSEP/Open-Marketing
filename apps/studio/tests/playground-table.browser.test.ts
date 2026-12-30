/** A data table on the Playground must be readable without scrolling sideways, at any window width. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import { createServer } from 'vite';
import { afterAll, beforeAll, expect, it } from 'vitest';

const binary = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath();
const root = fileURLToPath(new URL('..', import.meta.url));
let server: Awaited<ReturnType<typeof createServer>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

beforeAll(async () => {
  if (!existsSync(binary)) return;
  server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, configFile: false });
  await server.listen();
  browser = await chromium.launch({ executablePath: binary });
}, 60_000);
afterAll(async () => { await browser?.close(); await server?.close(); });

/** The shell's own grid: collapsed rail and open chat below 1280px, as the app sets them. */
const html = ({ width, mode }: { width: number; mode: string }) => `<!doctype html><html data-admin-theme="modernist" data-color-scheme="${mode}">
  <head><meta charset="utf-8"><script type="module">import '/src/styles.css'; import '/tests/support/playground-table-fixture.ts';</script></head>
  <body><div class="shell" data-chat-open="true" data-rail="${width < 1280}"><nav class="sidebar"></nav>
  <main class="workspace-main" data-agent-page="playground"><div class="canvas-content"></div></main></div></body></html>`;

async function open({ width, mode }: { width: number; mode: 'light' | 'dark' }, { columns }: { columns?: number } = {}): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width, height: 800 }, colorScheme: mode });
  await page.route(url => url.pathname === '/table-fixture', async route => route.fulfill({ contentType: 'text/html',
    body: await server!.transformIndexHtml('/table-fixture', html({ width, mode })) }));
  await page.goto(server!.resolvedUrls!.local[0] + 'table-fixture' + (columns ? '?columns=' + columns : ''));
  await page.locator('.jini-ui-data-table td').first().waitFor();
  return page;
}

/** How far the table runs past the box that would have to scroll, and any value cut off inside it. */
const overflow = (page: Page) => page.locator('.jini-ui-data-table').evaluate(table => {
  const scroller = table.parentElement!;
  const edge = scroller.getBoundingClientRect().right + 1;
  return { sideways: scroller.scrollWidth - scroller.clientWidth, page: document.documentElement.scrollWidth - innerWidth,
    cut: Array.from(table.querySelectorAll<HTMLElement>('td, th, .jini-ui-data-table-cell-text'))
      .filter(cell => cell.getBoundingClientRect().right > edge || cell.scrollWidth > cell.clientWidth + 1).map(cell => cell.textContent) };
});

it.skipIf(!existsSync(binary)).each([390, 900, 1100, 1440].flatMap(width => (['light', 'dark'] as const).map(mode => ({ width, mode }))))(
  'shows every column without sideways scrolling at $width px in $mode', async ({ width, mode }) => {
    const page = await open({ width, mode });
    try {
      await expect.poll(() => overflow(page)).toEqual({ sideways: 0, page: 0, cut: [] });
      // Every value keeps its column's name in reach: a header above it, or its own label beside it.
      const named = await page.locator('.jini-ui-data-table').evaluate(table => Array.from(table.querySelectorAll('tbody tr:first-child td'))
        .slice(1).every(cell => getComputedStyle(table.querySelector('tbody')!).display !== 'grid'
          || getComputedStyle(cell, '::before').content.length > 2));
      expect(named).toBe(true);
    } finally { await page.close(); }
  }, 30_000);

it.skipIf(!existsSync(binary))('lays rows out as labelled cards at 1100px, still sortable', async () => {
  const page = await open({ width: 1100, mode: 'light' });
  try {
    const cell = page.getByRole('cell', { name: '316,000' });
    await expect.poll(() => cell.evaluate(element => getComputedStyle(element, '::before').content)).toBe('"Impressions" / ""');
    const first = page.locator('tbody tr').first();
    await page.getByRole('button', { name: 'Clicks' }).click();
    await expect.poll(() => first.innerText()).toContain('Brand');
    // The totals row is a card too, and names its figures.
    await expect.poll(() => page.getByRole('cell', { name: '11,715' }).evaluate(element => getComputedStyle(element, '::before').content)).toBe('"Clicks" / ""');
    await expect.poll(() => overflow(page)).toEqual({ sideways: 0, page: 0, cut: [] });
  } finally { await page.close(); }
}, 30_000);

it.skipIf(!existsSync(binary))('keeps a table that fits as a table, and returns to one when the window widens', async () => {
  const page = await open({ width: 1100, mode: 'light' }, { columns: 3 });
  try {
    const display = () => page.locator('.jini-ui-data-table tbody').evaluate(body => getComputedStyle(body).display);
    await expect.poll(display).toBe('table-row-group');
    await page.setViewportSize({ width: 390, height: 800 });
    await expect.poll(display).toBe('grid');
    await page.setViewportSize({ width: 1100, height: 800 });
    await expect.poll(display).toBe('table-row-group');
  } finally { await page.close(); }
}, 30_000);
