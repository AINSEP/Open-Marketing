import { PLUGIN_UI_LAYER_ORDER, scopePluginLookCss } from '@jini-ai/agent-plugins/plugin-ui';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';

const binary = process.env.OM_STUDIO_CSS_BROWSER ?? chromium.executablePath();
const root = fileURLToPath(new URL('..', import.meta.url));
const html = `<!doctype html><html style="--jini-radius-sm: 12px">
  <link rel="stylesheet" href="/src/styles.css">
  <style>@layer jini-plugin { :where(.x button) { border-radius: 999px } :where(.x select) { appearance: auto } }</style>
  <h1 tabindex="-1">Studio</h1>
  <div class="x"><button>Plugin button</button><select aria-label="Plugin select"><option>One</option></select></div>
  <button>Studio button</button></html>`;

const layeredHtml = `<!doctype html><html>
  <link rel="stylesheet" href="/src/layers.css">
  <style>@layer overrides { .layer-probe { color: rgb(1, 2, 3) } }</style>
  <style>@layer jini-plugin { .layer-probe { color: rgb(4, 5, 6) } }</style>
  <p class="layer-probe">Probe</p></html>`;

it.skipIf(!existsSync(binary))('keeps a page overrides layer above plugin CSS that loads after it', async () => {
  const server = await createServer({
    root, server: { host: '127.0.0.1', port: 0 }, configFile: false, optimizeDeps: { noDiscovery: true },
  });
  try {
    await server.listen();
    const browser = await chromium.launch({ executablePath: binary });
    try {
      const page = await browser.newPage();
      await page.route('**/host-base-fixture', route => route.fulfill({ contentType: 'text/html', body: layeredHtml }));
      await page.goto(server.resolvedUrls!.local[0] + 'host-base-fixture');
      expect(await page.locator('.layer-probe').evaluate(element => getComputedStyle(element).color)).toBe('rgb(1, 2, 3)');
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 30_000);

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
      const select = page.getByRole('combobox', { name: 'Plugin select' });
      expect(await select.evaluate(control => getComputedStyle(control).appearance)).toBe('auto');
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 30_000);

const shapeCss = readFileSync(new URL('../src/host-match.css', import.meta.url), 'utf8');

it.skipIf(!existsSync(binary)).each([false, true])('matches live control tokens across mounts (prefix fallback: %s)', async selectorPrefix => {
  const browser = await chromium.launch({ executablePath: binary });
  try {
    const page = await browser.newPage();
    const mount = (look: string) => `<div data-jini-plugin="fixture" data-jini-look="${look}">
      <button>Button</button><input aria-label="Field"></div>`;
    await page.setContent(`<style>
      ${PLUGIN_UI_LAYER_ORDER}
      :root { --jini-radius-sm: 8px }
      @layer jini-plugin { [data-jini-plugin] :is(button, input) { border-radius: 24px } }
      ${scopePluginLookCss({ look: 'match-host', css: shapeCss }, { selectorPrefix })}
    </style>${mount('match-host')}${mount('match-host')}${mount('own')}`);
    const radii = () => page.locator('button, input').evaluateAll(controls => controls.map(control => getComputedStyle(control).borderRadius));
    expect(await radii()).toEqual(['8px', '8px', '8px', '8px', '24px', '24px']);
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--jini-radius-sm', '16px');
      document.querySelector('[data-jini-look="own"]')?.setAttribute('data-jini-look', 'match-host');
    });
    expect(await radii()).toEqual(['16px', '16px', '16px', '16px', '16px', '16px']);
  } finally { await browser.close(); }
}, 30_000);
