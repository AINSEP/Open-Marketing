import assert from 'node:assert/strict';
import { join } from 'node:path';
import { prompt } from './chat.mjs';

// Observe canvas text in CSS pixels, including translations applied by the renderer.
function observeReport() {
  const draw = CanvasRenderingContext2D.prototype.fillText;
  const labels = new WeakMap();
  CanvasRenderingContext2D.prototype.fillText = function (...args) {
    const [text, x, y] = args;
    const point = this.getTransform().transformPoint({ x, y });
    const rows = labels.get(this.canvas) ?? new Map();
    rows.set(text, point.y * this.canvas.clientHeight / this.canvas.height);
    labels.set(this.canvas, rows);
    draw.apply(this, args);
  };
  const activity = new Set();
  const dock = document.querySelector('#om-chat');
  new MutationObserver(() => activity.add(dock.innerText)).observe(dock, { childList: true, subtree: true, characterData: true });
  window.reportEvidence = canvas => ({ labels: Object.fromEntries(labels.get(canvas)), chat: [...activity].join('\n') });
}

export async function playgroundReport({ ctx }) {
  const { page } = ctx.session;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(observeReport);
  const target = page.locator('.playground-render-target');
  const cards = target.locator('.jini-chart-host');
  const first = cards.first();
  const table = cards.last().getByRole('table');
  let loading;
  await page.route(ctx.session.origin + '/api/addons/v1/chart-assets/*/provider.js', async route => {
    loading = { height: (await first.boundingBox())?.height, table: await first.getByRole('table').isVisible() };
    await route.continue();
  }, { times: 1 });
  await prompt({ ctx, step: { text: 'Show weekly spend and clicks for the last four weeks with a breakdown table.', reply: 'Here are the last four weeks.' } });
  await table.waitFor();
  await target.screenshot({ path: join(ctx.destination, 'weekly.png') });
  const canvas = first.locator('canvas').first();
  const { labels, chat, height } = await canvas.evaluate(el => ({ ...window.reportEvidence(el), height: el.clientHeight }));
  const title = labels['Weekly spend'];
  const unit = labels['Spend (USD)'];
  const week = labels['Week (UTC)'];
  const caption = await table.locator('caption').evaluate(el => parseFloat(getComputedStyle(el).paddingInlineStart));
  const previous = await cards.nth(-2).boundingBox();
  const last = await cards.last().boundingBox();
  const cells = await table.getByRole('cell').allTextContents();
  const checks = {
    '1 separate title and unit': !unit || !title || Math.abs(unit - title) >= 16,
    '2 fully visible axis name': !week || week <= height - 7,
    '3 formatted bar values': Object.hasOwn(labels, '$115.27'),
    '4 stable loading frame': loading?.height >= 250 && !loading.table,
    '5 padded table title': caption >= 12,
    '6 labelled category': await table.getByRole('columnheader', { name: 'Week', exact: true }).count() === 1,
    '7 formatted table': cells.includes('$115.27') && cells.includes('1,234'),
    '8 card spacing': last.y - previous.y - previous.height >= 12,
    '9 plain render activity': !/Assistant Render Ui|assistant_render_ui/i.test(chat) && /report|visualization/i.test(chat),
    '10 no phantom question': !chat.includes('Waiting for your answer above'),
  };
  assert.deepEqual(Object.keys(checks).filter(key => !checks[key]), []);
}
