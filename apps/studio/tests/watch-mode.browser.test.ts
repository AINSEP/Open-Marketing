import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';
import type { watchFixture } from './support/watch-browser.js';

declare global { interface Window { watchFixture: typeof watchFixture } }

const binary = process.env.OM_STUDIO_WATCH_BROWSER ?? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath();
const root = fileURLToPath(new URL('..', import.meta.url));
const html = '<!doctype html><div id="root"></div><script type="module" src="/tests/support/watch-browser.ts"></script>';

async function browserJourney({ run }: { run(page: Page): Promise<void> }): Promise<void> {
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, configFile: false });
  try {
    await server.listen();
    const browser = await chromium.launch({ executablePath: binary });
    try {
      const page = await browser.newPage();
      // Studio moves to clean paths such as /media-library, so every page load, reloads included, gets the fixture.
      await page.route('**/*', route => route.request().resourceType() === 'document' ? route.fulfill({ contentType: 'text/html', body: html }) : route.fallback());
      await page.goto(server.resolvedUrls!.local[0] + 'watch-fixture');
      await page.bringToFront();
      await run(page);
    } finally { await browser.close(); }
  } finally { await server.close(); }
}

/** The dock stays open across a reload of the tab, so only a closed dock needs the click. */
async function openAssistant({ page }: { page: Page }): Promise<void> {
  const opener = page.getByRole('button', { name: 'Open assistant', exact: true });
  await opener.or(page.getByRole('button', { name: 'Close assistant', exact: true })).first().waitFor();
  if (await opener.isVisible()) await opener.click();
}

async function send({ page, text }: { page: Page; text: string }): Promise<void> {
  await openAssistant({ page });
  await page.getByPlaceholder('Ask the assistant to do something…').fill(text);
  // Report the layout before rethrowing so a CI log shows why Send could not be clicked; never submit another way.
  await page.getByRole('button', { name: 'Send', exact: true }).click({ timeout: 8000 }).catch(async error => {
    const boxes = await page.evaluate(() => [...document.querySelectorAll('.jini-composer-footer, .jini-composer-footer *, .admin-chat-dock')]
      .filter(item => !(item.parentElement?.closest('.jini-runtime-picker')))
      .map(item => { const r = item.getBoundingClientRect(); const c = getComputedStyle(item); return item.className + ' x' + Math.round(r.x) + ' w' + Math.round(r.width) + ' ' + c.display + ' flex:' + c.flex + ' minw:' + c.minWidth + ' ov:' + c.overflow; }));
    console.warn('Send click failed', boxes.join('\n'));
    throw error;
  });
  await page.waitForFunction(() => window.watchFixture.started());
}

it.skipIf(!process.env.CI && process.env.OM_BROWSER_REQUIRED !== 'yes' && !existsSync(binary))('offers Jini Expand table for wide Markdown in the dock without squeezing words', async () => {
  await browserJourney({ run: async page => {
    await send({ page, text: 'Show the fixture table.' });
    await page.evaluate(() => window.watchFixture.publishReply({ text: '| Impressions | Conversions | Campaign | Description | Destination |\n| --- | --- | --- | --- | --- |\n| 1200 | 14 | Spring rollout | First public announcement | https://example.test/campaigns/spring |' }));
    const expand = page.getByRole('button', { name: 'Expand table' });
    await expand.click();
    await page.getByRole('dialog').getByRole('cell', { name: 'First public announcement' }).waitFor();
  } });
}, 30000);

it.skipIf(!process.env.CI && process.env.OM_BROWSER_REQUIRED !== 'yes' && !existsSync(binary))('stages the real brand form and resumes the exact granted call through Save draft', async () => {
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

it.skipIf(!process.env.CI && process.env.OM_BROWSER_REQUIRED !== 'yes' && !existsSync(binary))('keeps one Trash card and accepts exactly one trusted browser click', async () => {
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

it.skipIf(!process.env.CI && process.env.OM_BROWSER_REQUIRED !== 'yes' && !existsSync(binary))('restores the checked work mode and applies a background override only to the current turn', async () => {
  await browserJourney({ run: async page => {
    await page.getByRole('button', { name: 'Open assistant', exact: true }).click();
    const gear = page.getByRole('button', { name: 'Chat settings', exact: true });
    const keys = page.getByRole('button', { name: 'API keys', exact: true });
    await keys.click();
    const credentialDialog = page.getByRole('dialog', { name: 'API keys', exact: true });
    await credentialDialog.getByRole('button', { name: 'Close API keys' }).waitFor();
    expect(await credentialDialog.getAttribute('data-agent-private')).toBe('true');
    await page.keyboard.press('Escape');
    await credentialDialog.waitFor({ state: 'hidden' });
    expect(await keys.evaluate(button => button.ownerDocument.activeElement === button)).toBe(true);
    await gear.click();
    await page.getByRole('menuitem', { name: 'More settings…' }).click();
    const settings = page.getByRole('dialog', { name: 'Chat settings' });
    const watchOption = ({ name }: { name: string }) => settings.getByRole('radio', { name, exact: true });
    await expect(watchOption({ name: 'Auto' }).isChecked()).resolves.toBe(true);
    await watchOption({ name: 'Prefer watch' }).check();
    await expect(watchOption({ name: 'Prefer watch' }).isChecked()).resolves.toBe(true);
    await page.reload();
    await openAssistant({ page });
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
    await page.getByRole('dialog', { name: 'Chat settings' }).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.evaluate(() => window.watchFixture.clickChat({ handle: 'chat-api-keys' })))
      .resolves.toMatchObject({ clicked: 'chat-api-keys' });
    await credentialDialog.waitFor();
    await expect(page.evaluate(() => window.watchFixture.clickChat({ handle: 'chat-dock-toggle' })))
      .resolves.toContain('Chat control is unavailable');
    await page.keyboard.press('Escape');
    await expect(page.evaluate(() => window.watchFixture.clickChat({ handle: 'chat-history-toggle' })))
      .resolves.toMatchObject({ clicked: 'chat-history-toggle', after: { expanded: true } });
    await page.keyboard.press('Escape');
    await expect(page.evaluate(() => window.watchFixture.clickChat({ handle: 'chat-dock-toggle' })))
      .resolves.toMatchObject({ clicked: 'chat-dock-toggle', after: { expanded: false } });
  } });
}, 30000);

it.skipIf(!process.env.CI && process.env.OM_BROWSER_REQUIRED !== 'yes' && !existsSync(binary))('stops before changing the form when the staged brand revision is stale', async () => {
  await browserJourney({ run: async page => {
    await send({ page, text: 'Update the brand voice.' });
    const result = await page.evaluate(() => window.watchFixture.relay({ message: { phase: 'stage', runId: 'watch-run',
      call: { name: 'om_brand_save_draft', operationId: 'stale-op', input: { ...window.watchFixture.intended, expectedRevision: 6 } } } }));
    expect(result).toBe('unsent');
    expect(await page.getByLabel('Voice: use').inputValue()).toBe('Plain language');
    expect(await page.evaluate(() => window.watchFixture.effects())).toEqual({ approvals: 0, writes: [] });
  } });
}, 30000);

it.skipIf(!process.env.CI && process.env.OM_BROWSER_REQUIRED !== 'yes' && !existsSync(binary))('falls back before navigating when the attached Studio loses focus', async () => {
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

it.skipIf(!process.env.CI && process.env.OM_BROWSER_REQUIRED !== 'yes' && !existsSync(binary))('captures visible canvas context at send even when watching is off', async () => {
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

it.skipIf(!process.env.CI && process.env.OM_BROWSER_REQUIRED !== 'yes' && !existsSync(binary))('keeps edits when a trusted Brand draft approval encounters a conflict', async () => {
  await browserJourney({ run: async page => {
    page.setDefaultTimeout(7000);
    await page.goto(new URL('/creative?tab=brand-profile', page.url()).href);
    const name = page.getByRole('textbox', { name: 'Business name' });
    await page.locator('input[value="Fixture studio"]').waitFor();
    await name.fill('Keep my typed text');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    const allow = page.getByRole('button', { name: 'Allow', exact: true });
    await allow.evaluate(button => (button as HTMLButtonElement).click());
    expect(await page.evaluate(() => window.watchFixture.decisions())).toEqual([]);
    await allow.click();
    const effects = await page.evaluate(() => window.watchFixture.effects());
    expect(effects.writes).toEqual([expect.objectContaining({ call: expect.objectContaining({ name: 'om_brand_save_draft' }) })]);
    const [{ call }] = effects.writes;
    expect(await page.evaluate(() => window.watchFixture.decisions())).toEqual([{
      cardId: 'brand-review', operationId: call.operationId, argumentsDigest: 'a'.repeat(64), choice: 'allow',
    }]);
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    await refresh.click();
    await page.getByText('Brand changed elsewhere. Copy your edits, then Refresh').waitFor();
    expect(await name.inputValue()).toBe('Keep my typed text');
    expect(await name.isDisabled()).toBe(true);
    await refresh.click();
    await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[value="Changed elsewhere"]') !== null);
    expect(await name.inputValue()).toBe('Changed elsewhere');
  } });
}, 30000);

it.skipIf(!process.env.CI && process.env.OM_BROWSER_REQUIRED !== 'yes' && !existsSync(binary))('records a trusted campaign activation approval from chat', async () => {
  await browserJourney({ run: async page => {
    await send({ page, text: 'Review the paused campaign.' });
    await page.evaluate(() => window.watchFixture.publish({ value: window.watchFixture.activation() }));
    const allow = page.getByRole('button', { name: 'Approve and launch' });
    await allow.evaluate(button => (button as HTMLButtonElement).click());
    expect(await page.evaluate(() => window.watchFixture.decisions())).toEqual([]);
    await allow.click();
    expect(await page.evaluate(() => window.watchFixture.decisions())).toEqual([{
      cardId: 'launch-review', operationId: 'launch', argumentsDigest: 'b'.repeat(64), choice: 'allow',
    }]);
  } });
}, 30000);
