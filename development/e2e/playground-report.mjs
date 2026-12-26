import assert from 'node:assert/strict';
import { join } from 'node:path';
import { prompt } from './chat.mjs';

// Observe canvas text in CSS pixels, including translations applied by the renderer.
function observeReport() {
  const draw = CanvasRenderingContext2D.prototype.fillText;
  const labels = new WeakMap();
  CanvasRenderingContext2D.prototype.fillText = function () {
    const [text, x, y] = arguments;
    const point = this.getTransform().transformPoint({ x, y });
    const rows = labels.get(this.canvas) ?? new Map();
    rows.set(text, point.y * this.canvas.clientHeight / this.canvas.height);
    labels.set(this.canvas, rows);
    draw.apply(this, arguments);
  };
  const activity = new Set();
  const dock = document.querySelector('#om-chat');
  new MutationObserver(() => activity.add(dock.innerText)).observe(dock, { childList: true, subtree: true, characterData: true });
  window.reportEvidence = ({ canvas }) => ({ labels: Object.fromEntries(labels.get(canvas)), chat: [...activity].join('\n') });
}

/** The table can paint before the chart provider's stylesheet lands; read the caption padding once it settles. */
async function settledCaptionPadding({ table, page }) {
  const read = () => table.locator('caption').evaluate(function () { return parseFloat(getComputedStyle(arguments[0]).paddingInlineStart); });
  let padding = await read();
  for (let tries = 0; padding < 12 && tries < 20; tries++) {
    await page.waitForTimeout(250);
    padding = await read();
  }
  return padding;
}

export async function playgroundReport({ ctx }) {
  const { page } = ctx.session;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  if (page.viewportSize()) await page.setViewportSize({ ...page.viewportSize(), height: 1320 });
  if (process.env.OM_E2E_DARK_REPORT === '1') {
    await page.goto(ctx.session.origin + '/#appearance');
    await page.locator('[data-agent-element=appearance-mode]').selectOption('dark');
    await page.locator('.nav-top').getByRole('link', { name: 'Playground' }).click();
  }
  await page.evaluate(observeReport);
  const target = page.locator('.playground-render-target');
  const cards = target.locator('.jini-chart-host');
  const first = cards.first();
  const table = cards.last().getByRole('table');
  let loading;
  await page.route(ctx.session.origin + '/api/addons/v1/chart-assets/*/provider.js', async function () {
    const [route] = arguments;
    loading = { height: (await first.boundingBox())?.height, table: await first.getByRole('table').isVisible() };
    await route.continue();
  }, { times: 1 });
  await prompt({ ctx, step: { text: 'Show weekly spend and clicks for the last four weeks with a breakdown table.', reply: 'Here are the last four weeks.' } });
  await table.waitFor();
  const tableFrame = await cards.last().locator('[data-chart-fallback]').evaluate(function () {
    const [frame] = arguments;
    const card = frame.closest('.om-report');
    return { card: getComputedStyle(card).borderTopWidth, table: getComputedStyle(frame).borderTopWidth };
  });
  assert.deepEqual(tableFrame, { card: '1px', table: '0px' }, 'The report card supplies the table outline');
  await target.screenshot({ path: join(ctx.destination, 'weekly.png') });
  const canvas = first.locator('canvas').first();
  const { labels, chat, height } = await canvas.evaluate(function () {
    const [canvas] = arguments;
    const card = canvas.closest('.om-report') ?? canvas.closest('.jini-chart-host');
    const available = card.getBoundingClientRect().bottom - canvas.getBoundingClientRect().top;
    return { ...window.reportEvidence({ canvas }), height: Math.min(canvas.clientHeight, available) };
  });
  const title = labels['Weekly spend'];
  const unit = labels['Spend (USD)'];
  const week = labels['Week (UTC)'];
  const caption = await settledCaptionPadding({ table, page });
  const previous = await cards.nth(-2).boundingBox();
  const last = await cards.last().boundingBox();
  const cells = await table.getByRole('cell').allTextContents();
  const heading = await first.innerText();
  const column = await page.locator('.canvas-content').evaluate(function () {
    const [content] = arguments;
    return { width: content.getBoundingClientRect().width, room: Math.min(content.parentElement.clientWidth, parseFloat(getComputedStyle(content).maxWidth)) };
  });
  const checks = {
    '1 separate title and unit': heading.includes('Weekly spend') && (!unit || !title || Math.abs(unit - title) >= 16),
    '2 fully visible axis name': unit !== undefined && labels['Nov 23'] < height - 5 && week <= height - 7,
    '3 formatted bar values': Object.hasOwn(labels, '$115.27'),
    '4 stable loading frame': loading?.height >= 250 && !loading.table,
    '5 padded table title': caption >= 12,
    '6 labelled category': await table.getByRole('columnheader', { name: 'Week', exact: true }).count() === 1,
    '7 formatted table': cells.includes('$115.27') && cells.includes('1,234'),
    '8 card spacing': last.y - previous.y - previous.height >= 12,
    '9 plain render activity': !/Assistant Render Ui|assistant_render_ui/i.test(chat) && /report|visualization|Used \d+ tools?/i.test(chat),
    '10 no phantom question': !chat.includes('Waiting for your answer above'),
    '11 full-width page column': column.width >= column.room - 1,
  };
  if (ctx.scenario.id === '19-combo') {
    const values = ['$86.75', '$125.51', '$105.75', '$115.27'];
    const summary = await first.innerText();
    checks['headline totals and comparison'] = summary.includes('$433.28') && summary.includes('+9%') && summary.includes('4,718');
    // Derive marker centers from the rendered right-axis ticks and the fixture values.
    const clicks = [1024, 1358, 1102, 1234];
    const scale = (labels['1,200'] - labels['0']) / 1200;
    checks['line clears the spend labels'] = values.every((text, i) => Math.abs(labels[text] - (labels['0'] + scale * clicks[i])) >= 12);
  }
  checks['single dismiss icon'] = await target.locator('.playground-drawn-surface-dismiss').evaluate(function () {
    return getComputedStyle(arguments[0]).fontSize === '0px';
  });
  checks['table totals'] = await table.locator('tfoot').getByText('$433.28', { exact: true }).count() === 1;
  assert.deepEqual(Object.keys(checks).filter(key => !checks[key]), []);
}
