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
  await page.getByRole('button', { name: 'Open assistant', exact: true }).click();
  await page.getByPlaceholder('Ask the assistant to do something…').fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() => window.watchFixture.started());
}

it.skipIf(!existsSync(binary))('offers Jini Expand table for wide Markdown in the dock without squeezing words', async () => {
  await browserJourney({ run: async page => {
    await send({ page, text: 'Show the fixture table.' });
    await page.evaluate(() => window.watchFixture.publishReply({ text: '| Impressions | Conversions | Campaign | Description | Destination |\n| --- | --- | --- | --- | --- |\n| 1200 | 14 | Spring rollout | First public announcement | https://example.test/campaigns/spring |' }));
    const expand = page.getByRole('button', { name: 'Expand table' });
    await expand.click();
    await page.getByRole('dialog').getByRole('cell', { name: 'First public announcement' }).waitFor();
  } });
}, 30000);

it.skipIf(!existsSync(binary))('keeps Playground history, the dock toggle and the drawing close control reachable', async () => {
  await browserJourney({ run: async page => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByRole('link', { name: 'Playground', exact: true }).click();
    const assistant = page.getByRole('complementary', { name: 'Assistant' });
    const history = assistant.getByRole('button', { name: 'Chat history' });
    await history.click();
    expect(await history.getAttribute('aria-expanded')).toBe('true');
    await page.keyboard.press('Escape');
    await page.getByPlaceholder('Ask the assistant to do something…').fill('Draw a fixture');
    await assistant.getByRole('button', { name: 'Send', exact: true }).click();
    await page.evaluate(() => window.watchFixture.publishDrawing());
    await page.getByRole('button', { name: 'Close assistant' }).click();
    const canvas = page.getByRole('region', { name: 'Playground canvas' });
    const drawing = canvas.getByText('Fixture drawing');
    await drawing.waitFor();
    const close = canvas.getByRole('button', { name: 'Remove from canvas' });
    const space = await drawing.evaluate(node => {
      const card = node.closest('.playground-drawn-surface');
      const dismiss = card?.querySelector('button');
      const page = node.closest('main');
      return { gutter: node.getBoundingClientRect().left - (page?.getBoundingClientRect().left ?? 0),
        overlap: (dismiss?.getBoundingClientRect().bottom ?? 0) - node.getBoundingClientRect().top };
    });
    expect(space.gutter).toBeGreaterThanOrEqual(16);
    expect(space.overlap).toBeLessThanOrEqual(0);
    await close.click();
    await page.getByRole('button', { name: 'Open the assistant' }).click();
    await history.click();
    expect(await history.getAttribute('aria-expanded')).toBe('true');
  } });
}, 30000);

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
    const review = page.getByRole('article', { name: 'Review tool call', exact: true });
    const decision = review.getByRole('button', { name: 'Move to trash', exact: true });
    await decision.waitFor({ timeout: 7000 });
    await decision.evaluate(button => (button as HTMLButtonElement).click());
    expect(await page.evaluate(() => window.watchFixture.effects())).toEqual({ approvals: 0, writes: [] });
    expect(await page.locator('article.approval-card').count()).toBe(1);
    await decision.click({ timeout: 7000 });
    await review.getByText('Choice recorded · awaiting the server action result', { exact: true }).waitFor({ timeout: 7000 });
    expect(await page.evaluate(() => window.watchFixture.effects())).toEqual({ approvals: 1, writes: [] });
    expect(await page.evaluate(() => window.watchFixture.mediaStatus())).toBe('trashed');
  } });
}, 30000);

it.skipIf(!existsSync(binary))('restores the checked work mode and applies a background override only to the current turn', async () => {
  await browserJourney({ run: async page => {
    await page.getByRole('button', { name: 'Open assistant', exact: true }).click();
    const gear = page.getByRole('button', { name: 'Chat settings', exact: true });
    await gear.click();
    await page.getByRole('menuitem', { name: 'More settings…' }).click();
    const keys = page.getByRole('button', { name: 'API keys', exact: true });
    await keys.click();
    const credentialDialog = page.getByRole('dialog', { name: 'API keys', exact: true });
    await credentialDialog.getByRole('button', { name: 'Close API keys' }).waitFor();
    expect(await credentialDialog.getAttribute('data-agent-private')).toBe('true');
    await page.keyboard.press('Escape');
    await credentialDialog.waitFor({ state: 'hidden' });
    expect(await keys.evaluate(button => button.ownerDocument.activeElement === button)).toBe(true);
    const settings = page.getByRole('dialog', { name: 'Chat settings' });
    const watchOption = ({ name }: { name: string }) => settings.getByRole('radio', { name, exact: true });
    await expect(watchOption({ name: 'Auto' }).isChecked()).resolves.toBe(true);
    await watchOption({ name: 'Prefer watch' }).check();
    await expect(watchOption({ name: 'Prefer watch' }).isChecked()).resolves.toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Open assistant', exact: true }).click();
    await gear.click();
    await page.getByRole('menuitem', { name: 'More settings…' }).click();
    await expect(watchOption({ name: 'Prefer watch' }).isChecked()).resolves.toBe(true);
    await page.keyboard.press('Escape');
    await page.getByPlaceholder('Ask the assistant to do something…').fill('Save the draft. Do this in the background.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.waitForFunction(() => window.watchFixture.started());
    expect(await page.evaluate(() => window.watchFixture.requestedWatch())).toBe(false);
    await page.getByText('Working in background', { exact: true }).waitFor();
    await gear.click();
    await page.getByRole('menuitem', { name: 'More settings…' }).click();
    await expect(watchOption({ name: 'Prefer watch' }).isChecked()).resolves.toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.evaluate(() => window.watchFixture.setWorkMode({ text: 'background' })))
      .resolves.toMatchObject({ filled: 'chat-watch-preference', after: { value: 'background' } });
    await expect(page.evaluate(() => window.watchFixture.clickChat({ handle: 'chat-settings-toggle' })))
      .resolves.toMatchObject({ clicked: 'chat-settings-toggle', after: { expanded: true } });
    await expect(page.evaluate(() => window.watchFixture.clickChat({ handle: 'chat-settings-more' })))
      .resolves.toMatchObject({ clicked: 'chat-settings-more' });
    await expect(watchOption({ name: 'Prefer background' }).isChecked()).resolves.toBe(true);
    await expect(page.evaluate(() => window.watchFixture.clickChat({ handle: 'chat-api-keys' })))
      .resolves.toMatchObject({ clicked: 'chat-api-keys' });
    await credentialDialog.waitFor();
    await expect(page.evaluate(() => window.watchFixture.clickChat({ handle: 'chat-dock-toggle' })))
      .resolves.toContain('Chat control is unavailable');
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Chat settings' }).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.evaluate(() => window.watchFixture.clickChat({ handle: 'chat-history-toggle' })))
      .resolves.toMatchObject({ clicked: 'chat-history-toggle', after: { expanded: true } });
    await page.keyboard.press('Escape');
    await expect(page.evaluate(() => window.watchFixture.clickChat({ handle: 'chat-dock-toggle' })))
      .resolves.toMatchObject({ clicked: 'chat-dock-toggle', after: { expanded: false } });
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

it.skipIf(!existsSync(binary))('captures visible canvas context at send even when watching is off', async () => {
  const row = '<button id="fixture-focus" data-agent-selection="row" data-agent-selection-id="row-1">Private row contents</button>';
  const addons = '<button id="fixture-focus" data-agent-selection="addon" data-agent-selection-id="addon-1">First</button><div data-agent-selection="addon" data-agent-selection-id="addon-2">Second</div>';
  const dialog = '<div role="dialog" aria-modal="true" data-agent-selection="dialog" data-agent-selection-id="inspector">Private dialog contents</div>';
  const cases = [
    { markup: row, focus: true, selection: { kind: 'row', id: 'row-1' } },
    { markup: '<section role="tabpanel">' + row + '</section>', focus: true, hide: true },
    { markup: addons, focus: true, selection: { kind: 'addon', id: 'addon-1' } },
    { markup: addons },
    { markup: addons + dialog, focus: true, selection: { kind: 'dialog', id: 'inspector' } },
    { markup: addons + dialog.replace('aria-modal', 'hidden aria-modal'), focus: true, selection: { kind: 'addon', id: 'addon-1' } },
    { markup: addons + dialog.replace('aria-modal', 'data-agent-private aria-modal'), focus: true },
  ];
  await browserJourney({ run: async page => {
    await page.evaluate(() => { location.hash = '#media-library?tab=library'; });
    for (const fixture of cases) {
      const canvas = page.locator('[data-agent-page="media-library"]');
      await canvas.getByRole('tab', { name: 'Library', selected: true }).waitFor();
      await canvas.evaluate((element, markup) => element.insertAdjacentHTML('beforeend', markup), fixture.markup);
      const focused = canvas.locator('#fixture-focus');
      if (fixture.focus) await focused.focus();
      if (fixture.hide) await focused.evaluate(element => { element.closest('section')!.hidden = true; });
      await send({ page, text: 'What is this? Do this in the background.' });
      expect(await page.evaluate(() => window.watchFixture.requestedWatch())).toBe(false);
      expect(await page.evaluate(() => window.watchFixture.requestedScreen())).toMatchObject({ page: 'media-library', tab: 'library', activeTab: 'library' });
      expect((await page.evaluate(() => window.watchFixture.requestedScreen()))?.selection).toEqual(fixture.selection);
      await page.reload();
    }
  } });
}, 45000);
