import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { memoryPath } from '@open-marketing/contracts';
import { chromium, type Page } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';
import { sampleSnapshot } from '../src/shared/api/sample-data.js';
import { testRuntime } from './support/runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath();

async function withStudio(required: { verify: (input: { page: Page }) => Promise<void> }, optional?: { setup: (input: { page: Page; url: string }) => Promise<void> }) {
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, configFile: false });
  try {
    await server.listen();
    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage({ viewport: { width: 1340, height: 960 }, colorScheme: 'light' });
      const url = server.resolvedUrls!.local[0]!;
      await optional?.setup({ page, url });
      await page.goto(url);
      await required.verify({ page });
    } finally { await browser.close(); }
  } finally { await server.close(); }
}

it.skipIf(!existsSync(executablePath))('supports keyboard navigation in the gear menu and restores focus on Escape', async () => {
  await withStudio({ async verify({ page }) {
    const gear = page.getByRole('button', { name: 'Settings', exact: true });
    const menu = page.getByRole('menu', { name: 'Settings' });
    const settings = menu.getByRole('menuitem', { name: 'Go to settings' });
    const dark = menu.getByRole('menuitemcheckbox', { name: 'Dark mode' });
    await gear.focus();
    await page.keyboard.press('Enter');
    expect(await settings.evaluate(element => element === document.activeElement)).toBe(true);
    await page.keyboard.press('ArrowDown');
    expect(await dark.evaluate(element => element === document.activeElement)).toBe(true);
    await page.keyboard.press('Space');
    // The key press returns before React has drawn the new state.
    await expect.poll(() => dark.getAttribute('aria-checked')).toBe('true');
    await expect.poll(() => page.locator('html').getAttribute('data-color-scheme')).toBe('dark');
    await page.keyboard.press('Escape');
    expect(await menu.isVisible()).toBe(false);
    expect(await gear.evaluate(element => element === document.activeElement)).toBe(true);
    await page.reload();
    await gear.click();
    expect(await dark.getAttribute('aria-checked')).toBe('true');
  } });
}, 60_000);

it.skipIf(!existsSync(executablePath))('keeps the entire focus ring inside the shared page tab strip', async () => {
  await withStudio({ async verify({ page }) {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Go to settings' }).click();
    const active = page.getByRole('tab', { selected: true });
    await page.keyboard.press('Tab');
    await active.focus();
    const stripStyle = await page.getByRole('tablist', { name: 'Page sections' }).evaluate(element => getComputedStyle(element).borderBottomWidth);
    expect(stripStyle).toBe('1px');
    expect(await active.evaluate(element => getComputedStyle(element).borderBottomWidth)).toBe('3px');
    const ring = await active.evaluate(element => {
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      const parent = element.closest('[role=tablist]')!;
      const strip = parent.getBoundingClientRect();
      const bottom = strip.bottom - parseFloat(getComputedStyle(parent).borderBottomWidth) - bounds.bottom;
      const offset = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
      return { top: bounds.top - offset - strip.top, left: bounds.left - offset - strip.left,
        bottom: bottom - offset, underlineClearance: bottom, style: style.outlineStyle };
    });
    expect(ring.style).toBe('solid');
    expect(ring.underlineClearance).toBeGreaterThanOrEqual(0);
    expect(Math.min(ring.top, ring.left, ring.bottom)).toBeGreaterThanOrEqual(0);
  } });
}, 60_000);

const fixtureMetrics = { rssBytes: 700_000_000, memoryMetric: 'rss', cpuPercent: 12, memoryWarning: false, cpuWarning: false };
const memoryResponse = { ok: true, value: { status: 'available', sampledAt: 1, pollIntervalMs: 5000,
  total: fixtureMetrics, groups: [{ id: 'server', ...fixtureMetrics, processes: [{ pid: 20, name: 'Fixture server',
    role: 'server', rssBytes: fixtureMetrics.rssBytes, cpuPercent: fixtureMetrics.cpuPercent, cpuWarning: false, memoryMetric: 'rss' }] }] } };

async function setupHttpFixture({ page, url }: { page: Page; url: string }, optional?: { responses: Readonly<Record<string, unknown>> }) {
  await page.route(url, async route => {
    const response = await route.fetch();
    const html = (await response.text()).replace('<head>', '<head><meta name="om-server-url" content="/">');
    await route.fulfill({ response, body: html });
  });
  await page.route(url + 'api/**', async route => {
    const request = new URL(route.request().url());
    const response = optional?.responses[request.pathname + request.search] ?? optional?.responses[request.pathname];
    if (response) await route.fulfill({ json: response });
    else await route.abort();
  });
}

function setupMemoryFixture(required: { page: Page; url: string }) {
  return setupHttpFixture(required, { responses: { [memoryPath]: memoryResponse } });
}

async function checkMemoryDialog({ page }: { page: Page }) {
  const dialog = page.getByRole('dialog', { name: 'Memory and CPU' });
  await dialog.getByRole('cell', { name: 'Fixture server' }).waitFor();
  const appearance = await dialog.evaluate(element => {
    const sample = document.createElement('span');
    sample.style.backgroundColor = 'var(--jini-surface)';
    sample.style.color = 'var(--jini-panel-text)';
    element.append(sample);
    const surface = getComputedStyle(sample);
    const style = getComputedStyle(element);
    const result = { border: style.borderTopWidth, colorsMatch: style.color === surface.color && style.backgroundColor === surface.backgroundColor };
    sample.remove();
    return result;
  });
  expect(appearance).toEqual({ border: '1px', colorsMatch: true });
  await page.keyboard.press('Escape');
  expect(await dialog.isVisible()).toBe(false);
}

it.skipIf(!existsSync(executablePath))('themes the memory breakdown in light and dark and closes it with Escape', async () => {
  await withStudio({ async verify({ page }) {
    const gear = page.getByRole('button', { name: 'Settings', exact: true });
    const menu = page.getByRole('menu', { name: 'Settings' });
    const memory = menu.getByRole('menuitem', { name: /^Memory: ~/ });
    await gear.click();
    await memory.click();
    await checkMemoryDialog({ page });
    await menu.getByRole('menuitemcheckbox', { name: 'Dark mode' }).click();
    await memory.click();
    await checkMemoryDialog({ page });
  } }, { setup: setupMemoryFixture });
}, 60_000);

it.skipIf(!existsSync(executablePath))('keeps the pinned reconnect toast clear of the top bar and dismisses it', async () => {
  await withStudio({ async verify({ page }) {
    const bar = page.getByRole('group', { name: 'Top bar' });
    const toast = bar.getByRole('status').filter({ hasText: 'Reconnecting to server' });
    await toast.waitFor();
    const message = await toast.boundingBox();
    const heading = await bar.getByRole('heading', { level: 1 }).boundingBox();
    const gear = bar.getByRole('button', { name: 'Settings', exact: true });
    expect(message).not.toBeNull();
    expect(heading).not.toBeNull();
    expect(message!.y).toBeGreaterThanOrEqual(heading!.y + heading!.height);
    await gear.click({ trial: true });
    await toast.getByRole('button', { name: 'Dismiss' }).click();
    expect(await toast.isVisible()).toBe(false);
  } }, { setup: setupMemoryFixture });
}, 60_000);

it.skipIf(!existsSync(executablePath))('wraps long media titles above the Share and menu actions', async () => {
  const title = 'Spring collection hero image with a longer descriptive title';
  const date = '2026-12-20T12:00:00Z';
  const asset = { id: 'fixture-hero', title, alt: '', caption: '', credit: '', filename: 'hero.png',
    contentType: 'image/png', width: 640, height: 480, origin: 'upload', status: 'active', createdAt: date, updatedAt: date };
  const snapshot = sampleSnapshot({ clock: testRuntime().runtime.clock });
  await withStudio({ async verify({ page }) {
    await page.getByRole('link', { name: 'Media', exact: true }).click();
    const heading = page.getByRole('tabpanel', { name: 'Library' }).getByRole('heading', { name: title, exact: true });
    await heading.waitFor();
    const dimensions = await heading.evaluate(element => ({ width: element.clientWidth, text: element.scrollWidth }));
    expect(dimensions.text).toBeLessThanOrEqual(dimensions.width);
    const card = page.getByRole('tabpanel', { name: 'Library' }).locator('.jini-media-card').filter({ hasText: title });
    await card.getByRole('button', { name: 'Share', exact: true }).waitFor();
  } }, { setup: input => setupHttpFixture(input, { responses: {
    '/api/studio/snapshot': { ok: true, value: { ...snapshot, mode: 'connected' } },
    '/api/media?limit=100&status=active': { ok: true, value: { items: [asset], cursor: null } },
    '/api/media?limit=100&status=trashed': { ok: true, value: { items: [], cursor: null } },
  } }) });
}, 60_000);

it.skipIf(!existsSync(executablePath))('wraps a long provider name inside the API tab', async () => {
  const name = 'W'.repeat(80);
  const snapshot = sampleSnapshot({ clock: testRuntime().runtime.clock });
  await withStudio({ async verify({ page }) {
    await page.setViewportSize({ width: 800, height: 850 });
    await page.getByRole('link', { name: 'AI Agents', exact: true }).click();
    await page.getByRole('tab', { name: 'API' }).click();
    const chip = page.getByRole('tab', { name });
    await chip.waitFor({ timeout: 8000 });
    for (const width of [800, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      const widths = await chip.evaluate(element => {
        const panel = element.closest('.ai-api')!;
        return { available: panel.clientWidth, chip: element.getBoundingClientRect().width, content: panel.scrollWidth };
      });
      expect(widths.chip).toBeLessThanOrEqual(widths.available);
      expect(widths.content).toBeLessThanOrEqual(widths.available);
    }
  } }, { async setup(input) {
    await input.page.addInitScript(() => {
      const fetchHttp = window.fetch.bind(window);
      window.fetch = (resource, init) => {
        if (typeof resource !== 'string' || !resource.startsWith('/api/frontend-sessions/stream?')) return fetchHttp(resource, init);
        const frame = JSON.stringify({ type: 'attached', sessionId: 'fixture', bindToken: 'fixture' });
        const stream = new ReadableStream({
          start(controller) { controller.enqueue(new TextEncoder().encode('data: ' + frame + '\n\n')); },
        });
        return Promise.resolve(new Response(stream, { headers: { 'content-type': 'text/event-stream' } }));
      };
    });
    await setupHttpFixture(input, { responses: {
      '/api/studio/snapshot': { ok: true, value: { ...snapshot, mode: 'connected' } },
      '/api/assistant/settings': { ok: true, value: {
        settings: { mode: 'sandbox', model: 'fixture', connectionId: null },
        ready: false, status: 'disconnected',
        runtimes: [{ id: 'fixture', name, mode: 'model', available: false, authStatus: 'missing', models: [], reasoningOptions: [] }],
      } },
    } });
  } });
}, 60_000);

it.skipIf(!existsSync(executablePath))('keeps inactive Marketplace tab text at the theme’s muted contrast', async () => {
  await withStudio({ async verify({ page }) {
    await page.getByRole('link', { name: 'Creators', exact: true }).click();
    const label = page.getByRole('tab', { selected: false }).getByText('Influencers', { exact: true });
    expect(await label.evaluate(element => getComputedStyle(element).opacity)).toBe('1');
  } });
}, 60_000);

it.skipIf(!existsSync(executablePath))('keeps the Chat page title for screen readers and shows the chat title on the top bar line', async () => {
  await withStudio({ async verify({ page }) {
    await page.getByRole('link', { name: 'Chat', exact: true }).click();
    const bar = page.getByRole('group', { name: 'Top bar' });
    const heading = bar.getByRole('heading', { name: 'Chat', level: 1 });
    // Chat has one header: the page title is clipped away on screen but stays in the accessibility tree.
    await heading.waitFor({ state: 'attached', timeout: 3000 });
    const title = page.locator('.om-jini-chat.chat-page').getByRole('heading', { level: 2 });
    await title.waitFor();
    // The chat's stylesheet arrives with the chat, so the title is in place once the heading is clipped.
    await expect.poll(async () => (await heading.boundingBox())?.width).toBeLessThanOrEqual(1);
    const shown = (await title.boundingBox())!;
    const history = (await bar.getByRole('group', { name: 'History' }).boundingBox())!;
    expect(Math.abs((shown.y + shown.height / 2) - (history.y + history.height / 2))).toBeLessThanOrEqual(2);
    expect(shown.x).toBeGreaterThanOrEqual(history.x + history.width);
  } });
}, 60_000);
