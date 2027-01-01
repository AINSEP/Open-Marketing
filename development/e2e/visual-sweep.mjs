import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { visitCoverage } from './coverage.mjs';
import { inspectDom } from './visual-dom.mjs';
import { keysDialog, keysOpener, showSettings } from './journeys.mjs';

const settling = /^(?:Loading|Checking)(?: (?:your |the )?.+)?(?:…|\.{3})?$/i;

// Only click known, reversible empty-state actions. Planned/disabled pages in
// scenario 25 deliberately have no action. A missing action is a finding.
const emptyStates = [
  { text: 'No campaigns yet', action: 'Change limit', role: 'link', next: '[data-tab-id="allowance"][aria-selected=true]' },
  // The empty Playground offers exactly one starter, and it drafts a chart request.
  { text: 'Ask the assistant to draw a chart or table. It will appear here.', action: 'Ask for a chart',
    role: 'button', next: '[data-agent-label="Message draft"]', drafted: /chart/i, only: '.playground-canvas' },
  { text: 'No skills installed', action: 'Add a skill', role: 'button', next: '[data-tab-id="add"][aria-selected=true]' },
  { text: 'No alerts', action: 'Refresh alerts', role: 'button', next: '[data-tab-id="alerts"][aria-selected=true]' },
];

async function emptyAction({ page, scope }) {
  for (const state of emptyStates) {
    if (!await scope.getByText(state.text, { exact: true }).isVisible()) continue;
    const problem = await useEmptyState({ page, state });
    if (problem) return problem;
  }
}

async function useEmptyState({ page, state: { action, role, next, drafted, only } }) {
  const trigger = page.getByRole(role, { name: action, exact: true });
  if (!await trigger.count()) return 'Empty state has no ' + action + ' action';
  const actions = only ? await page.locator(only).getByRole('button').filter({ visible: true }).count() : 1;
  if (actions !== 1) return 'Empty state offers ' + actions + ' actions instead of one ' + action;
  await trigger.click();
  await page.locator(next).waitFor();
  if (drafted && !drafted.test(await draftText({ page, next }))) return action + ' did not draft its request';
}

/** The composer may be a textarea or a contenteditable; give the prefill a moment to land. */
async function draftText({ page, next }) {
  const read = ({ selector }) => {
    const element = document.querySelector(selector);
    return (element?.value ?? element?.textContent ?? '').trim();
  };
  await page.waitForFunction(read, { selector: next }, { timeout: 5_000 }).catch(() => { /* The capture still records the current page when the optional readiness selector times out. */ return undefined; });
  return page.evaluate(read, { selector: next });
}

async function inspectScreen({ page, scope, dark, evidence }) {
  const findings = [];
  const pending = scope.getByText(settling).filter({ visible: true })
    .or(scope.locator('[aria-label]').filter({ visible: true }).and(scope.getByLabel(settling)));
  await pending.first().waitFor({ state: 'hidden', timeout: 30_000 })
    .catch(() => /* The finding records the timeout for the sweep report. */ findings.push('Loading or checking did not settle'));
  findings.push(...await page.evaluate(inspectDom, { dark }));
  if (evidence) await page.screenshot({ path: evidence });
  const empty = await emptyAction({ page, scope }).catch(error => 'Empty-state action failed: ' + error.message.split('\n')[0]);
  if (empty) findings.push(empty);
  return findings;
}

async function dialogReachability({ page }) {
  const keys = await keysDialog({ page });
  // Rows are sorted and each lands when its own status read answers. One that lands above OpenAI after Save
  // was scrolled into view pushes it off screen, so measure only once no row is still loading.
  await keys.locator('li[aria-busy="true"]').first().waitFor({ state: 'detached' });
  const save = keys.getByRole('region', { name: 'OpenAI API key', exact: true }).getByRole('button', { name: 'Save', exact: true });
  await keys.getByRole('region', { name: 'OpenAI API key', exact: true }).getByLabel('API key', { exact: true }).fill('sk-fixture-visual-only');
  await save.click({ trial: true });
  const box = await save.boundingBox();
  assert(box && box.y + box.height <= 770 && box.x + box.width <= 1026, 'Save is outside the narrow viewport');
  await keys.getByRole('button', { name: 'Close API keys' }).click();
  const focused = page.locator(':focus');
  await keysOpener({ page }).and(focused).waitFor();
  await showSettings({ page });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Chat settings', exact: true }).and(focused).waitFor();
}

function visualScope() {
  const selection = process.env.OM_E2E_VISUAL_ROUTES;
  return selection ? new Set(selection.split(',')) : undefined;
}

async function auditViewport({ ctx, dark, routes, viewport, findings }) {
  const { page } = ctx.session;
  await page.setViewportSize(viewport);
  await visitCoverage({ ctx, audit: async ({ scope, label }) => {
    const filename = label.replace(/^\//, '').replaceAll(' / ', '-').replaceAll('/', '-') + '-' + viewport.width + '.png';
    const evidence = routes ? join(ctx.destination, filename) : undefined;
    const problems = await inspectScreen({ page, scope, dark, evidence });
    findings.push(...problems.map(problem => label + ' (' + viewport.width + 'px) — ' + problem));
  } }, { routes });
}

export async function visualSweep({ ctx, dark }) {
  const { page, origin } = ctx.session;
  const findings = [];
  const routes = visualScope();
  const viewports = routes ? [{ width: 1332, height: 874 }, { width: 1000, height: 874 }]
    : [dark ? { width: 1024, height: 768 } : { width: 1440, height: 900 }];
  await page.setViewportSize(viewports[0]);
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce' });
  await page.goto(origin + '/#appearance');
  await page.locator('[data-agent-element="appearance-mode"]').selectOption(dark ? 'dark' : 'light');
  await page.locator('html[data-color-scheme=' + (dark ? 'dark' : 'light') + ']').waitFor();
  await page.evaluate(async () => { await document.fonts.ready; });
  for (const viewport of viewports) await auditViewport({ ctx, dark, routes, viewport, findings });
  if (dark && !routes) await dialogReachability({ page }).catch(error => findings.push(error.message.split('\n')[0]));
  await writeFile(join(ctx.destination, 'visual-audit.json'), JSON.stringify(findings, null, 2) + '\n');
  assert(findings.length === 0, findings.slice(0, 8).join(' | '));
}
