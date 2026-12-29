/** The settings card in a real browser: jsdom lays nothing out, so it cannot see unstyled fields. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Locator } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';

const binary = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath();
const root = fileURLToPath(new URL('..', import.meta.url));
const html = ({ mode }: { mode: string }) => `<!doctype html><html data-admin-theme="modernist" data-color-scheme="${mode}"><head><meta charset="utf-8">
  <script type="module">import '/src/styles.css'; import '/tests/support/diagnostic-services-fixture.ts';</script></head><body><main></main></body></html>`;

const box = async (locator: Locator) => (await locator.boundingBox())!;

it.skipIf(!existsSync(binary)).each((['light', 'dark'] as const).flatMap(mode => [390, 1100].map(width => ({ mode, width }))))(
  'lays each setting out as a label over a full-width control at $width px in $mode', async ({ mode, width }) => {
    const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, configFile: false });
    try {
      await server.listen();
      const browser = await chromium.launch({ executablePath: binary });
      try {
        const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme: mode });
        await page.route('**/settings-fixture', async route => route.fulfill({ contentType: 'text/html',
          body: await server.transformIndexHtml('/settings-fixture', html({ mode })) }));
        await page.goto(server.resolvedUrls!.local[0] + 'settings-fixture');
        await page.getByRole('button', { name: 'Set up' }).click();
        const dialog = page.getByRole('dialog');
        const controls = [dialog.getByRole('textbox', { name: 'Endpoint' }), dialog.getByRole('combobox', { name: 'Authentication' }),
          dialog.locator('input[type=password]')];
        const form = await box(dialog.locator('.jini-dialog-body'));
        for (const [index, name] of ['Endpoint', 'Authentication', 'Token'].entries()) {
          const label = await box(dialog.locator('label', { hasText: name })), control = await box(controls[index]!);
          expect(label.y + label.height, name + ' label sits above its control').toBeLessThanOrEqual(control.y + 1);
          expect(control.width, name + ' control fills the form').toBeGreaterThan(form.width * 0.8);
          expect(control.x + control.width, name + ' control stays inside the form').toBeLessThanOrEqual(form.x + form.width + 1);
        }
        const secret = await box(controls[2]!), reveal = await box(dialog.getByRole('button', { name: 'Show Token' }));
        expect(reveal.x + reveal.width, 'the reveal button sits inside its field').toBeLessThanOrEqual(secret.x + secret.width + 1);
        expect(reveal.x).toBeGreaterThan(secret.x);
        // A control takes the theme's surface, not the browser's own grey.
        const colours = await controls[0]!.evaluate(element => ({ own: getComputedStyle(element).backgroundColor,
          dialog: getComputedStyle(element.closest('dialog')!).backgroundColor }));
        expect(colours.own).toBe(colours.dialog);
      } finally { await browser.close(); }
    } finally { await server.close(); }
  }, 60_000);
