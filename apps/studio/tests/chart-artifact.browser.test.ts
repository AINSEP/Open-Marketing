import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';

const binary = process.env.OM_STUDIO_CHART_BROWSER ?? chromium.executablePath();
const artifact = new URL('../../../content/plugins/charts-echarts/0.1.0/', import.meta.url);
const origin = 'http://chart.test';
const rows = [{ source: 'Meta', a: 40, b: 12, c: 33, d: 16 }, { source: 'Google Ads', a: 27, b: 20, c: 51, d: 9 },
    { source: 'TikTok Ads', a: 64, b: 38, c: 15, d: 27 }];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

beforeAll(async () => { if (existsSync(binary)) browser = await chromium.launch({ executablePath: binary }); });
afterAll(async () => { await browser?.close(); });

async function mountArtifact({ page, spec }: { page: Page; spec: ChartSpec }) {
    const js = await readFile(new URL('client/provider.js', artifact), 'utf8');
    const css = await readFile(new URL('client/styles.css', artifact), 'utf8');
    await page.route(origin + '/provider.js', route => route.fulfill({ contentType: 'application/javascript', body: js }));
    await page.route(origin + '/', route => route.fulfill({ contentType: 'text/html', body: '<style>' + css
        + '</style><main style="width:360px"></main><script type="module">'
        + 'import { mount } from "/provider.js"; mount({ element: document.querySelector("main"), spec: '
        + JSON.stringify(spec).replaceAll('<', '\\u003c') + ', theme: { mode: "light" } });</script>' }));
    await page.goto(origin);
}

it.skipIf(!existsSync(binary)).each([{ kind: 'pie', keys: ['a'] }, { kind: 'line', keys: ['a', 'b'] },
    { kind: 'bar', keys: ['a', 'b', 'c', 'd'] }])('renders $kind from the shipped chart bundle', async ({ kind, keys }) => {
    const page = await browser!.newPage();
    try {
        const manifest = JSON.parse(await readFile(new URL('jini.plugin.json', artifact), 'utf8'));
        expect(manifest.browserProviders[0].kinds).toContain(kind);
        await mountArtifact({ page, spec: { kind, categoryKey: 'source', series: keys.map(key => ({ key })), data: rows, title: 'Lead sources' } });
        await page.waitForFunction(() => {
            const canvas = document.querySelector('canvas');
            const rgba = canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
            return rgba?.some((value, index) => index % 4 === 3 && value > 0);
        });
        await expect(page.getByRole('img', { name: 'Lead sources' }).count()).resolves.toBe(1);
    } finally { await page.close(); }
});

it.skipIf(!existsSync(binary))('shows both units in a single hover card at narrow widths', async () => {
    const page = await browser!.newPage({ reducedMotion: 'reduce' });
    try {
        await mountArtifact({ page, spec: {
            kind: 'combo', categoryKey: 'week', title: 'Weekly performance',
            series: [{ key: 'spend', label: 'Spend (USD)' }, { key: 'clicks', label: 'Clicks' }],
            data: [{ week: 'Nov 16', spend: 105.75, clicks: 1102 }, { week: 'Nov 23', spend: 115.27, clicks: 1234 }],
        } });
        await page.locator('canvas').first().hover({ position: { x: 244, y: 120 } });
        const tooltip = page.locator('.jini-echarts-tooltip');
        await tooltip.waitFor({ state: 'visible', timeout: 3000 });
        const text = await tooltip.innerText();
        expect(text).toContain('Nov 23');
        expect(text).toContain('$115.27');
        expect(text).toContain('1,234');
    } finally { await page.close(); }
});
