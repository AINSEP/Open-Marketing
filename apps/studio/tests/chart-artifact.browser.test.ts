import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';

const binary = process.env.OM_STUDIO_CHART_BROWSER ?? chromium.executablePath();
const artifact = new URL('../../../content/plugins/charts-echarts/0.1.2/', import.meta.url);
const origin = 'http://chart.test';
const rows = [{ source: 'Meta', a: 40, b: 12, c: 33, d: 16 }, { source: 'Google Ads', a: 27, b: 20, c: 51, d: 9 },
    { source: 'TikTok Ads', a: 64, b: 38, c: 15, d: 27 }];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

beforeAll(async () => { if (existsSync(binary)) browser = await chromium.launch({ executablePath: binary }); });
afterAll(async () => { await browser?.close(); });

async function mountArtifact({ page, spec, width = 360, mode = 'light' }: { page: Page; spec: ChartSpec; width?: number; mode?: 'light' | 'dark' }) {
    const js = await readFile(new URL('client/provider.js', artifact), 'utf8');
    const css = await readFile(new URL('client/styles.css', artifact), 'utf8');
    await page.route(origin + '/provider.js', route => route.fulfill({ contentType: 'application/javascript', body: js }));
    await page.route(origin + '/', route => route.fulfill({ contentType: 'text/html', body: '<style>' + css
        + '</style><main data-color-scheme="' + mode + '" style="width:' + width + 'px"></main><script type="module">'
        + 'import { mount } from "/provider.js"; mount({ element: document.querySelector("main"), spec: '
        + JSON.stringify(spec).replaceAll('<', '\\u003c') + ', theme: { mode: "' + mode + '" } });</script>' }));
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

type Corner = { x: number; y: number };
type Drawn = { text: string; corners: Corner[]; covered: number };
type Recorder = { drawn: { text: string; corners: Corner[] }[] };

/** Canvas has no DOM to query, so record where each string lands, after rotation, as four corners. */
async function drawnText({ spec, width, mode = 'light' }: { spec: ChartSpec; width: number; mode?: 'light' | 'dark' }): Promise<Drawn[]> {
    const page = await browser!.newPage({ reducedMotion: 'reduce', viewport: { width: width + 40, height: 500 } });
    try {
        await page.addInitScript(() => {
            const recorder = window as unknown as Recorder;
            recorder.drawn = [];
            const fill = CanvasRenderingContext2D.prototype.fillText;
            CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
                const box = this.measureText(text);
                const left = x - box.actualBoundingBoxLeft, right = x + box.actualBoundingBoxRight;
                const top = y - box.actualBoundingBoxAscent, bottom = y + box.actualBoundingBoxDescent;
                const matrix = this.getTransform();
                recorder.drawn.push({ text, corners: [[left, top], [right, top], [right, bottom], [left, bottom]]
                    .map(([px, py]) => { const point = matrix.transformPoint({ x: px, y: py }); return { x: point.x, y: point.y }; }) });
                fill.call(this, text, x, y, maxWidth);
            };
        });
        await mountArtifact({ page, spec, width, mode });
        await page.waitForFunction(() => (window as unknown as Recorder).drawn.length > 0);
        return await page.evaluate(() => {
            const canvas = document.querySelector('canvas')!;
            const context = canvas.getContext('2d')!;
            return [...new Map((window as unknown as Recorder).drawn.map(item => [item.text, item])).values()].map(({ text, corners }) => {
                const xs = corners.map(point => point.x), ys = corners.map(point => point.y);
                const pixels = context.getImageData(Math.floor(Math.min(...xs)), Math.floor(Math.min(...ys)),
                    Math.ceil(Math.max(...xs) - Math.min(...xs)), Math.ceil(Math.max(...ys) - Math.min(...ys))).data;
                let covered = 0;
                // The first series colors in each theme: a label that touches one is drawn over the shape.
                const fills = ['0,122,82', '40,73,113', '162,139,21', '145,50,175', '116,53,27', '51,148,193',
                    '53,210,156', '144,154,234', '226,170,29', '234,190,244', '234,100,61', '50,143,143'];
                for (let at = 0; at < pixels.length; at += 4) if (fills.includes(pixels.slice(at, at + 3).join(','))) covered++;
                return { text, corners, covered };
            });
        });
    } finally { await page.close(); }
}

/** Separating axis test for two rotated boxes. */
function overlaps({ first, second }: { first: Corner[]; second: Corner[] }): boolean {
    return [first, second].every(shape => shape.every((point, index) => {
        const next = shape[(index + 1) % shape.length]!;
        const axis = { x: point.y - next.y, y: next.x - point.x };
        const span = ({ corners }: { corners: Corner[] }) => corners.map(corner => corner.x * axis.x + corner.y * axis.y);
        const one = span({ corners: first }), other = span({ corners: second });
        return Math.max(...one) > Math.min(...other) && Math.max(...other) > Math.min(...one);
    }));
}

const stages = [['Impressions', 316000], ['Clicks', 9900], ['Landing views', 7000], ['Signups', 900], ['Trials', 500], ['Orders', 424]] as const;
it.skipIf(!existsSync(binary)).each([260, 420, 760, 900, 1100].flatMap(width => (['light', 'dark'] as const).map(mode => ({ width, mode }))))(
    'keeps funnel stage names off the funnel at $width px in $mode', async ({ width, mode }) => {
        const drawn = await drawnText({ width, mode, spec: { kind: 'funnel', categoryKey: 'stage', series: [{ key: 'count' }],
            data: stages.map(([stage, count]) => ({ stage, count })) } });
        const labels = drawn.filter(({ text }) => text.includes(':'));
        expect(labels).toHaveLength(stages.length);
        expect(labels.filter(({ covered }) => covered > 0).map(({ text }) => text)).toEqual([]);
    });

const day = ({ index }: { index: number }) => new Date(Date.UTC(2026, 11, 1 + index)).toISOString().slice(0, 10);
const dated = ({ kind, days }: { kind: 'line' | 'bar'; days: number }): ChartSpec => ({ kind, categoryKey: 'date', series: [{ key: 'clicks' }],
    data: Array.from({ length: days }, (_, index) => ({ date: day({ index }), clicks: 100 + index * 7 })) });

it.skipIf(!existsSync(binary)).each((['line', 'bar'] as const).flatMap(kind => [320, 360, 420, 600].map(width => ({ kind, width }))))(
    'labels every date of a two-week $kind chart at $width px without collisions', async ({ kind, width }) => {
        const labels = (await drawnText({ width, spec: dated({ kind, days: 14 }) })).filter(({ text }) => /^Dec \d+$/.test(text));
        expect(labels.map(({ text }) => text)).toEqual(Array.from({ length: 14 }, (_, index) => `Dec ${index + 1}`));
        expect(labels.filter((label, index) => labels.slice(index + 1).some(other => overlaps({ first: label.corners, second: other.corners })))).toEqual([]);
    });

// 610px is the Playground chart in an 1100px window; a month is the usual range there.
it.skipIf(!existsSync(binary)).each([{ kind: 'line' }, { kind: 'bar' }] as const)(
    'labels every date of a month-long $kind chart at the width of an 1100px window', async ({ kind }) => {
        const labels = (await drawnText({ width: 610, spec: dated({ kind, days: 30 }) })).filter(({ text }) => /^Dec \d+$/.test(text));
        expect(labels).toHaveLength(30);
        expect(labels.filter((label, index) => labels.slice(index + 1).some(other => overlaps({ first: label.corners, second: other.corners })))).toEqual([]);
    });

it.skipIf(!existsSync(binary)).each([220, 320, 480].map(width => ({ width })))(
    'thins a month of dates at $width px rather than letting them collide', async ({ width }) => {
        const labels = (await drawnText({ width, spec: dated({ kind: 'line', days: 31 }) })).filter(({ text }) => /^Dec \d+$/.test(text));
        expect(labels.length).toBeGreaterThan(3);
        expect(labels.filter((label, index) => labels.slice(index + 1).some(other => overlaps({ first: label.corners, second: other.corners })))).toEqual([]);
    });
