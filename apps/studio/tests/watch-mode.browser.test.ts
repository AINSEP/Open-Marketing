import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';
import type { watchFixture } from './support/watch-browser.js';

declare global { interface Window { watchFixture: typeof watchFixture } }

const binary = process.env.OM_STUDIO_WATCH_BROWSER ?? chromium.executablePath();
const root = fileURLToPath(new URL('..', import.meta.url));
const html = '<!doctype html><div id="root"></div><script type="module" src="/tests/support/watch-browser.ts"></script>';

async function browserJourney({ run }: { run(page: Page): Promise<void> }): Promise<void> {
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, configFile: false });
  try {
    await server.listen();
    const browser = await chromium.launch({ executablePath: binary });
    try {
      const page = await browser.newPage();
      await page.route('**/watch-fixture', route => route.fulfill({ contentType: 'text/html', body: html }));
      await page.goto(server.resolvedUrls!.local[0] + 'watch-fixture');
      await page.bringToFront();
      await run(page);
    } finally { await browser.close(); }
  } finally { await server.close(); }
}

async function send({ page, text }: { page: Page; text: string }): Promise<void> {
  await page.getByRole('button', { name: 'Assistant', exact: true }).click();
  await page.getByPlaceholder('Ask the assistant to do something…').fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() => window.watchFixture.started());
}

it.skipIf(!existsSync(binary))('stages the real brand form and resumes the exact granted call through Save draft', async () => {
  await browserJourney({ run: async page => {
    await send({ page, text: 'Use short sentences and avoid superlatives.' });
    const staged = await page.evaluate(() => window.watchFixture.relay({ message: { phase: 'stage', runId: 'watch-run',
      call: { name: 'om_brand_save_draft', operationId: 'brand-op', input: window.watchFixture.intended } } }));
    expect(staged).toBe('ready');
    expect(await page.getByLabel('Voice: use').inputValue()).toBe('Short sentences');
    expect(await page.getByLabel('Voice: avoid').inputValue()).toBe('Superlatives');
    expect((await page.evaluate(() => window.watchFixture.effects())).writes).toEqual([]);
    await expect(page.evaluate(() => window.watchFixture.relay({ message: { phase: 'submit', runId: 'watch-run', operationId: 'brand-op' } }))).resolves.toBe('submitted');
    expect((await page.evaluate(() => window.watchFixture.effects())).writes).toEqual([{
      runId: 'watch-run', frontendSessionId: 'watch-frontend', watchToken: 'watch-token',
      call: { name: 'om_brand_save_draft', operationId: 'brand-op', input: await page.evaluate(() => window.watchFixture.intended) },
    }]);
    await page.getByText('Saved', { exact: true }).waitFor();
  } });
}, 30000);

it.skipIf(!existsSync(binary))('keeps one Trash card and accepts exactly one trusted browser click', async () => {
  await browserJourney({ run: async page => {
    await send({ page, text: 'Move the spring photo to Trash.' });
    const staged = await page.evaluate(() => window.watchFixture.relay({ message: { phase: 'stage', runId: 'watch-run',
      call: { name: 'om_media_trash', operationId: 'media-op', input: { assetId: 'fixture-photo' } } } }));
    expect(staged).toBe('ready');
    expect(await page.evaluate(async () => {
      const card = window.watchFixture.review();
      const result = await window.watchFixture.relay({ message: { phase: 'review', runId: 'watch-run', card } });
      window.watchFixture.publish({ value: card });
      return result;
    })).toBe('ready');
    const decision = page.getByRole('article', { name: 'Review tool call' }).getByRole('button', { name: 'Move to trash', exact: true });
    await decision.evaluate(button => (button as HTMLButtonElement).click());
    expect(await page.evaluate(() => window.watchFixture.effects())).toEqual({ approvals: 0, writes: [] });
    expect(await page.getByRole('article', { name: 'Review tool call' }).count()).toBe(1);
    await decision.click();
    await page.getByText('Moved to trash.', { exact: true }).waitFor();
    expect(await page.evaluate(() => window.watchFixture.effects())).toEqual({ approvals: 1, writes: [] });
  } });
}, 30000);

it.skipIf(!existsSync(binary))('uses a typed background override for the current turn without changing the preference', async () => {
  await browserJourney({ run: async page => {
    await send({ page, text: 'Save the draft. Do this in the background.' });
    expect(await page.evaluate(() => window.watchFixture.requestedWatch())).toBe(false);
    expect(await page.getByRole('combobox', { name: 'Assistant work mode' }).inputValue()).toBe('auto');
    await page.getByText('Working in background', { exact: true }).waitFor();
  } });
}, 30000);

it.skipIf(!existsSync(binary))('stops before changing the form when the staged brand revision is stale', async () => {
  await browserJourney({ run: async page => {
    await send({ page, text: 'Update the brand voice.' });
    const result = await page.evaluate(() => window.watchFixture.relay({ message: { phase: 'stage', runId: 'watch-run',
      call: { name: 'om_brand_save_draft', operationId: 'stale-op', input: { ...window.watchFixture.intended, expectedRevision: 6 } } } }));
    expect(result).toBe('unsent');
    expect(await page.getByLabel('Voice: use').inputValue()).toBe('Plain language');
    expect(await page.evaluate(() => window.watchFixture.effects())).toEqual({ approvals: 0, writes: [] });
  } });
}, 30000);

it.skipIf(!existsSync(binary))('falls back before navigating when the attached Studio loses focus', async () => {
  await browserJourney({ run: async page => {
    await send({ page, text: 'Update the brand voice.' });
    const route = await page.locator('[data-agent-page]').getAttribute('data-agent-page');
    const result = await page.evaluate(() => {
      Object.defineProperty(document, 'hasFocus', { value: () => false });
      return window.watchFixture.relay({ message: { phase: 'stage', runId: 'watch-run',
        call: { name: 'om_brand_save_draft', operationId: 'background-op', input: window.watchFixture.intended } } });
    });
    expect(result).toBe('background');
    expect(await page.locator('[data-agent-page]').getAttribute('data-agent-page')).toBe(route);
  } });
}, 30000);
