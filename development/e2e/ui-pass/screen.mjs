// Put the app into a look, a size and a dock state, open a screen, photograph it and measure it.
import { join } from 'node:path';
import { control, press } from './guard.mjs';
import { focusState, measureDom } from './measure.mjs';
import { looks, photoName, sizes } from './plan.mjs';

const draft = '[data-agent-label="Message draft"]';
// Same key as Studio's dock-open hook.
const dockKey = 'om.chat-dock.v1';
const busy = /^(?:Loading|Checking)(?: (?:your |the )?.+)?(?:…|\.{3})?$/i;
// Jini's spinners, and any region that says it is still working.
const spinners = '.jini-loading-spinner, [data-jini-part$=".spinner"], [aria-busy="true"]';
const loadingMs = 15_000;
const aliases = { '/addons/integrations': '/addons/agent-plugins', plugins: '/addons/plugins' };

const visit = ({ session, hash }) => session.page.goto(session.origin + '/#' + hash);

export async function applyLook({ session, look }) {
  if (session.look === look) return;
  const { theme, mode } = looks[look], { page } = session;
  await page.setViewportSize(sizes.wide);
  await visit({ session, hash: 'appearance' });
  await press({ page, key: 'theme:' + theme });
  await page.locator('[data-agent-element="appearance-mode"]').selectOption(mode);
  await page.locator('html[data-color-scheme="' + mode + '"]').waitFor({ timeout: 10_000 });
  await page.emulateMedia({ colorScheme: mode, reducedMotion: 'reduce' });
  session.look = look;
}

/** Studio remembers the dock for the tab, so set that and reload: the toggle can sit under the dock on a phone.
 * @param {{ page: import('playwright-core').Page, open: boolean }} required */
async function setDock({ page, open }) {
  if (await page.locator(draft).isVisible() === open) return true;
  await page.evaluate(([key, value]) => sessionStorage.setItem(key, value), [dockKey, String(open)]);
  await page.reload();
  return page.locator(draft).waitFor({ state: open ? 'visible' : 'hidden', timeout: 10_000 }).then(() => true, () => { /* The timeout becomes a failed visibility assertion in the caller. */ return false; });
}

/** A detached frame has nothing left to wait for.
 * @param {{ frame: import('playwright-core').Frame }} required */
async function stillLoading({ frame }) {
  const count = ({ locator }) => locator.filter({ visible: true }).count().catch(() => { /* A detached frame has stopped contributing loading indicators. */ return 0; });
  return await count({ locator: frame.locator(spinners) }) + await count({ locator: frame.getByText(busy) }) > 0;
}

/** The page and its embedded frames; a screen still loading at the limit is not photographed as a normal one.
 * @param {{ page: import('playwright-core').Page }} required */
async function waitLoaded({ page }) {
  const until = Date.now() + loadingMs;
  for (;;) {
    const loading = await Promise.all(page.frames().map(frame => stillLoading({ frame })));
    if (!loading.includes(true)) return;
    if (Date.now() >= until) throw new Error('still loading after ' + loadingMs / 1_000 + ' seconds');
    await page.waitForTimeout(250);
  }
}

async function settle({ page, holding }) {
  await page.locator('main').first().waitFor({ timeout: 15_000 });
  if (!holding) await waitLoaded({ page });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(holding ? 1_500 : 600);
  // A spinner can start after the first pause, once the screen's own code has loaded.
  if (!holding) await waitLoaded({ page });
}

const bare = ({ route }) => route.replace(/^\//, '');

/** Studio rewrites '#/audience' to the path '/audience', so the screen is the fragment if one is left, else the path.
 * Query values are dropped, so a failure message can carry the result. */
function shownRoute({ page }) {
  const { pathname, hash } = new URL(page.url());
  return bare({ route: decodeURIComponent(hash.length > 1 ? hash.slice(1) : pathname).split('?')[0] });
}

function checkArrived({ page, route }) {
  if (!route) return;
  const expected = [route, aliases[route]].filter(Boolean).map(name => bare({ route: name }));
  const actual = shownRoute({ page });
  if (!expected.includes(actual))
    throw new Error('Address changed to another screen: expected /' + expected[0] + ', saw /' + actual);
}

const mainText = ({ page }) => page.locator('main').first().innerText();

async function openTab({ page, tab }) {
  const target = page.locator('[role="tab"][data-tab-id="' + tab + '"]').first();
  await target.waitFor({ timeout: 10_000 });
  if (await target.getAttribute('aria-selected') === 'true') return [];
  const before = await mainText({ page });
  await press({ page, key: 'tab:' + tab });
  await page.waitForTimeout(500);
  return before === await mainText({ page }) ? ['deadTab: ' + tab + ' changes nothing'] : [];
}

/** The document never scrolls here, so grow the window to the tallest scroller and shoot, then put it back. */
async function shoot({ page, file, size }) {
  const tall = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('main, main *, #om-chat *')]
    .filter(e => /(auto|scroll)/.test(getComputedStyle(e).overflowY)).map(e => e.scrollHeight - e.clientHeight)));
  if (tall > 0) await page.setViewportSize({ width: size.width, height: Math.min(size.height + tall, 4000) });
  await page.screenshot({ path: file, type: 'jpeg', quality: 70 });
  if (tall > 0) await page.setViewportSize(size);
}

/** Fail or hold every read so the screen's own error or loading state shows.
 * @param {{ page: import('playwright-core').Page, state: string }} required */
async function starve({ page, state }) {
  if (state !== 'error' && state !== 'loading') return;
  await page.route('**/api/**', route => {
    if (route.request().method() !== 'GET') return route.fallback();
    if (state === 'loading') return undefined;
    return route.fulfill({ status: 500, contentType: 'application/json',
      body: JSON.stringify({ ok: false, error: { code: 'unavailable', message: 'Could not load. Try again.' } }) });
  });
}

const transient = ({ state }) => state === 'error' || state === 'loading';

async function loadUnit({ session, unit }) {
  const { page } = session;
  await starve({ page, state: unit.state });
  await visit({ session, hash: unit.hash });
  if (transient({ state: unit.state })) await page.reload();
  await settle({ page, holding: unit.state === 'loading' });
  checkArrived({ page, route: unit.route });
}

function screenFile({ session, unit, view }) {
  const state = unit.state === 'full' && !session.seeded ? 'unseeded' : unit.state;
  return photoName({ ...unit, ...view, state });
}

async function placeDock({ page, unit, view }) {
  if (unit.route === '/chat' || await setDock({ page, open: view.dock })) return;
  throw new Error('Chat dock would not ' + (view.dock ? 'open' : 'close'));
}

export async function photographScreen({ session, unit, view, out }) {
  const { page } = session, size = sizes[view.size];
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await applyLook({ session, look: view.look });
  await page.setViewportSize(size);
  await visit({ session, hash: 'appearance' });
  await loadUnit({ session, unit });
  const findings = unit.tab ? await openTab({ page, tab: unit.tab }) : [];
  await placeDock({ page, unit, view });
  await settle({ page, holding: unit.state === 'loading' });
  const measured = await measureDom({ page });
  const file = screenFile({ session, unit, view });
  await shoot({ page, file: join(out, file), size });
  return { file, findings, measured };
}

/** Tab must stay inside, Escape must close, focus must return to the control that opened it.
 * @param {{ page: import('playwright-core').Page, opener: import('playwright-core').Locator }} required */
async function keyboardChecks({ page, opener }) {
  const findings = [];
  for (let step = 0; step < 20 && !findings.length; step += 1) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(focusState);
    if (!at.inModal) findings.push('focusLeftSurface: ' + at.element);
    else if (!at.ring) findings.push('noFocusRing: ' + at.element);
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  if (await page.locator('dialog:modal, [role="menu"]').filter({ visible: true }).count()) findings.push('escapeDidNotClose');
  else if (!await opener.evaluate(element => element === document.activeElement).catch(() => { /* A detached opener cannot still own focus. */ return false; }))
    findings.push('focusNotReturned');
  return findings;
}

export async function photographDialog({ session, unit, view, out }) {
  const { page } = session, size = sizes[view.size];
  await applyLook({ session, look: view.look });
  await page.setViewportSize(size);
  await visit({ session, hash: unit.id ? unit.hash : unit.on });
  await page.reload();
  await settle({ page });
  if (!await setDock({ page, open: unit.dock })) throw new Error('Chat dock would not move');
  let opener;
  if (unit.hover) await control({ page, key: unit.hover }).first().hover();
  for (const key of unit.open) {
    const target = await press({ page, key });
    opener ??= target;
    await page.waitForTimeout(400);
  }
  if (!unit.still && !await page.locator('dialog[open], [role="dialog"], [role="menu"]').filter({ visible: true }).count())
    throw new Error('Nothing opened');
  const measured = await measureDom({ page });
  const file = photoName({ ...unit, ...view });
  await shoot({ page, file: join(out, file), size });
  return { file, findings: unit.still ? [] : await keyboardChecks({ page, opener }), measured };
}
