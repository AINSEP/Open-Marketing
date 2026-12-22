import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Locator, type Page } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath();

function luminance({ color }: { color: string }): number {
  const channels = color.match(/[\d.]+/g)!.slice(0, 3).map(value => Number(value) / 255);
  const linear = channels.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
}

function contrast({ foreground, background }: { foreground: string; background: string }): number {
  const a = luminance({ color: foreground });
  const b = luminance({ color: background });
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

async function checkRow({ row, checked }: { row: Locator; checked: boolean }) {
  const appearance = await row.evaluate(element => {
    const tick = getComputedStyle(element.querySelector('.jini-dock-settings-menu-check')!);
    const row = getComputedStyle(element);
    const menu = getComputedStyle(element.closest('[role=menu]')!);
    const background = row.backgroundColor === 'rgba(0, 0, 0, 0)' ? menu.backgroundColor : row.backgroundColor;
    return { foreground: row.color, background,
      tick: tick.color, visibility: tick.visibility };
  });
  expect(await row.getAttribute('aria-checked')).toBe(String(checked));
  expect(contrast(appearance)).toBeGreaterThanOrEqual(4.5);
  expect(appearance.visibility).toBe(checked ? 'visible' : 'hidden');
  if (checked) expect(contrast({ foreground: appearance.tick, background: appearance.background })).toBeGreaterThanOrEqual(3);
}

async function verifyToggles({ page, url, scheme }: { page: Page; url: string; scheme: string }) {
  await page.addInitScript(value => localStorage.setItem('om.appearance.v1', value), scheme);
  await page.goto(url);
  await page.getByRole('button', { name: 'Open assistant', exact: true }).click();
  const toggle = page.getByRole('button', { name: 'Chat settings', exact: true });
  const menu = page.getByRole('menu', { name: 'Chat settings' });
  await toggle.click();
  await page.mouse.move(0, 0);
  expect(await page.locator('html').getAttribute('data-color-scheme')).toBe(scheme);
  const done = menu.getByRole('menuitemcheckbox', { name: 'Done line' });
  const thinking = menu.getByRole('menuitemcheckbox', { name: 'Thinking' });
  await checkRow({ row: done, checked: true });
  await checkRow({ row: thinking, checked: false });
  await done.click();
  await thinking.click();
  await page.mouse.move(0, 0);
  await checkRow({ row: done, checked: false });
  await checkRow({ row: thinking, checked: true });
  await done.hover();
  await checkRow({ row: done, checked: false });
  await thinking.hover();
  await checkRow({ row: thinking, checked: true });
  await verifySegments({ group: menu.getByRole('group', { name: 'Tool calls' }), names: ['Show', 'Collapsed', 'Hidden'] });
  await verifySegments({ group: menu.getByRole('group', { name: 'Reply length' }), names: ['Short', 'Normal', 'Detailed'] });
}

async function verifySegments({ group, names }: { group: Locator; names: readonly string[] }) {
  for (const name of names) {
    const option = group.getByRole('menuitemradio', { name });
    await option.click();
    expect(await group.getByRole('menuitemradio', { checked: true }).count()).toBe(1);
    expect(await option.getAttribute('aria-checked')).toBe('true');
  }
}

it.skipIf(!existsSync(executablePath)).each(['light', 'dark'])('keeps the %s chat menu toggles legible in both states', async scheme => {
  const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, configFile: false });
  try {
    await server.listen();
    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage();
      await verifyToggles({ page, url: server.resolvedUrls!.local[0]!, scheme });
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 60_000);
