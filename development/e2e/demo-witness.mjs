import assert from 'node:assert/strict';
import { until } from './environment.mjs';

export const replySelector = '[data-agent-label="A reply from the assistant"]';

export async function chartMarks({ page, target, labels }) {
  const chart = page.locator(target).locator('xpath=ancestor-or-self::*[contains(concat(" ", normalize-space(@class), " "), " jini-chart-host ")][1]');
  const fallback = chart.locator('[data-chart-fallback][hidden]');
  await fallback.waitFor({ state: 'attached' });
  const drawing = chart.locator('[data-chart-renderer] [data-om-chart-provider] :is(canvas, svg)').first();
  await drawing.waitFor();
  await until({ label: 'painted chart', check: () => drawing.evaluate(function () {
    const [element] = arguments; // Playwright supplies the drawing element as the first argument.
    if (!(element instanceof HTMLCanvasElement)) return Boolean(element.querySelector('path, rect, line, circle, polygon'));
    const pixels = element.getContext('2d')?.getImageData(0, 0, element.width, element.height).data;
    return pixels?.some((value, index) => index % 4 === 3 && value > 0);
  }) });
  for (const { label, value } of labels) {
    const row = fallback.getByRole('row', { includeHidden: true }).filter({ hasText: label });
    await row.getByText(String(value), { exact: true }).waitFor({ state: 'attached' });
  }
}

export async function screenshotFreeDock({ page }) {
  const dock = page.locator('#om-chat');
  const reply = dock.locator(replySelector).last();
  const copy = reply.getByRole('button', { name: 'Copy message', exact: true });
  await copy.waitFor();
  const footer = reply.locator('.jini-message-usage').last();
  await footer.waitFor();
  const message = reply.locator('.jini-message-content').last();
  const chip = dock.locator('[data-chat-addons]');
  const title = dock.getByRole('heading', { level: 2 }).first();
  const mic = dock.locator('.jini-composer-footer .jini-push-to-talk');
  const picker = dock.locator('.jini-composer-footer .jini-runtime-trigger').first();
  const boxes = await Promise.all([copy, message, chip, title, footer, picker].map(el => el.boundingBox()));
  assert(boxes.every(Boolean), 'Dock controls, context, reply and usage need visible bounds');
  // A browser without speech input draws no microphone.
  boxes.push(await mic.count() ? await mic.boundingBox() : null);
  assert(boxes[0].y + boxes[0].height <= boxes[4].y + 2, 'Copy follows the status or usage footer');
  const hit = [[1, 2], [1, 3], [2, 3], [1, 4], [2, 4], [3, 4], [5, 6]]
    .find(([first, second]) => boxes[first] && boxes[second] && overlaps({ a: boxes[first], b: boxes[second] }));
  if (hit) assert.fail(await overlapReport({ dock, boxes, hit }));
}

/** Names the two parts and says where the transcript was scrolled, so a CI log is enough to find the cause. */
async function overlapReport({ dock, boxes, hit }) {
  const names = ['copy', 'reply', 'context chip', 'title', 'usage line', 'AI picker', 'microphone'];
  const list = await dock.locator('.jini-message-list').evaluate((/** @type {Element} */ element) =>
    ({ scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }));
  const [first, second] = hit;
  return `Dock parts overlap: ${names[first]} ${JSON.stringify(boxes[first])} and ${names[second]} ${JSON.stringify(boxes[second])}; transcript ${JSON.stringify(list)}`;
}

function overlaps({ a, b }) {
  return Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 2 &&
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 2;
}

export async function streamingComposition({ page }) {
  const writing = page.locator('#om-chat').getByText(/^Writing(?:…|\.{3})?$/);
  await writing.waitFor();
  assert.equal(await page.locator(replySelector).last().locator('.jini-message-content').getByText(/^Writing(?:…|\.{3})?$/).count(), 0,
    'Writing was rendered in the assistant reply');
}

export async function terminalComposition({ page }) {
  await page.locator('#om-chat').getByText(/^Writing(?:…|\.{3})?$/).waitFor({ state: 'hidden' });
  await page.locator(replySelector).last().waitFor();
  assert.equal(await page.locator('#om-chat').getByText(/Cost unknown|Partial total/).count(), 0, 'Unknown-cost footer is visible');
}

export async function cardPresentation({ page, card, labels }) {
  const matching = page.getByLabel('Assistant', { exact: true }).locator('article.approval-card')
    .filter({ has: page.getByText(card.operationId, { exact: true }) });
  for (const label of labels) await matching.getByText(label, { exact: false }).first().waitFor();
  await matching.getByRole('button', { name: /^Allow(?: once)?$/ }).waitFor();
  await matching.getByRole('button', { name: 'Cancel', exact: true }).waitFor();
  const leaked = await matching.evaluate((/** @type {Element} */ element, { ids }) => {
    const copy = element.cloneNode(true);
    for (const details of copy.querySelectorAll('details')) details.remove();
    const visibleText = copy.textContent;
    return visibleText.includes(ids.operation) || visibleText.includes(ids.digest);
  }, { ids: { operation: card.operationId, digest: card.argumentsDigest } });
  assert(!leaked, 'Review showed internal operation ID or digest outside Details');
  // A card that already lists its inputs keeps only the exact request and ids folded, under "Technical details".
  await matching.locator('details > summary').getByText(/^(?:Technical details|Details)$/).first().waitFor();
}
