import assert from 'node:assert/strict';
import { until } from './environment.mjs';

export const replySelector = '[data-agent-label="A reply from the assistant"]';

export async function chartMarks({ page, target }) {
  const chart = page.locator(target);
  await chart.waitFor();
  await until({ label: 'real chart mark', check: async () => {
    const box = await chart.locator('svg .recharts-bar-rectangle path').first().boundingBox({ timeout: 400 });
    return box && box.width > 0 && box.height > 0;
  } });
  await chart.locator('svg').getByText('201', { exact: true }).waitFor();
  await chart.locator('svg .recharts-bar-rectangle path').first().hover();
  await chart.getByText('23', { exact: true }).waitFor();
}

export async function screenshotFreeDock({ page }) {
  const dock = page.locator('#om-chat');
  const copy = dock.getByRole('button', { name: 'Copy', exact: true }).last();
  await copy.waitFor();
  const footer = dock.locator('.jini-chat-pane__status').last();
  const message = dock.locator(replySelector).last();
  const chip = dock.locator('[data-chat-addons]');
  const title = dock.getByRole('heading', { level: 2 }).first();
  const boxes = await Promise.all([copy, message, chip, title].map(el => el.boundingBox()));
  assert(boxes.every(Boolean), 'Dock controls, context and reply need visible bounds');
  const footerBox = await footer.isVisible() && await footer.boundingBox();
  if (footerBox) assert(boxes[0].y + boxes[0].height <= footerBox.y + 2, 'Copy follows the status or usage footer');
  for (const [first, second] of [[1, 2], [1, 3], [2, 3]]) {
    assert(!overlaps({ a: boxes[first], b: boxes[second] }), 'Dock chip, title or reply overlap');
  }
}

function overlaps({ a, b }) {
  return Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 2 &&
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 2;
}

export async function streamingComposition({ page }) {
  const writing = page.locator('#om-chat').getByText(/^Writing(?:…|\.{3})?$/);
  await writing.waitFor();
  assert.equal(await page.locator(replySelector).last().getByText(/^Writing(?:…|\.{3})?$/).count(), 0,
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
  for (const name of ['Allow', 'Cancel']) await matching.getByRole('button', { name, exact: true }).waitFor();
  const leaked = await matching.evaluate((element, values) => {
    const copy = element.cloneNode(true);
    for (const details of copy.querySelectorAll('details')) details.remove();
    return values.some(value => copy.textContent.includes(value));
  }, [card.operationId, card.argumentsDigest]);
  assert(!leaked, 'Review showed internal operation ID or digest outside Details');
  await matching.locator('details').getByText('Details', { exact: true }).waitFor();
}
