import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const rounded = ({ ms }) => Math.round(ms);
const elapsed = ({ since }) => rounded({ ms: performance.now() - since });

/** Attach to a fresh Playwright page before navigation. Paths omit queries and credentials.
 * @param {{ page: import('playwright-core').Page, origin: string,
 * requestBudget: (input: { request: import('playwright-core').Request, url: URL }) => number,
 * ignoreRequest?: (input: { request: import('playwright-core').Request, url: URL }) => boolean }} required */
export function recordStartup({ page, origin, requestBudget, ignoreRequest = () => false }) {
  const started = performance.now();
  const active = new Map();
  const timings = [];
  const events = { request: begin, requestfinished: finish, requestfailed: finish };

  /** @param {import('playwright-core').Request} request */
  function begin(request) {
    const url = new URL(request.url());
    if (url.origin !== origin || ignoreRequest({ request, url })) return;
    const name = request.method() + ' ' + url.pathname;
    active.set(request, { name, budgetMs: requestBudget({ request, url }), since: performance.now() });
  }

  /** @param {import('playwright-core').Request} request */
  function finish(request) {
    const item = active.get(request);
    if (!item) return;
    active.delete(request);
    const { responseEnd } = request.timing();
    append({ ...item, ms: responseEnd < 0 ? elapsed(item) : rounded({ ms: responseEnd }),
      state: request.failure() ? 'failed' : 'finished' });
  }

  function append({ name, budgetMs, ms, state }) {
    timings.push({ name, budgetMs, ms, state });
  }

  function attachRequests() {
    for (const [event, handler] of Object.entries(events)) page.on(event, handler);
  }

  function detachRequests() {
    for (const [event, handler] of Object.entries(events)) page.off(event, handler);
  }

  async function withoutRequests({ work }) {
    assert.equal(active.size, 0, 'Finish measured requests before suspending startup timing');
    detachRequests();
    try { return await work(); } finally { attachRequests(); }
  }

  attachRequests();

  async function milestone({ name, budgetMs, ready, fromNavigation = false }) {
    const since = fromNavigation ? started : performance.now();
    try {
      const browserMs = await ready({ timeout: budgetMs });
      append({ name, budgetMs, ms: typeof browserMs === 'number' ? rounded({ ms: browserMs }) : elapsed({ since }), state: 'ready' });
    } catch (cause) {
      append({ name, budgetMs, ms: elapsed({ since }), state: 'not ready' });
      throw new Error('Startup milestone not ready: ' + name, { cause });
    }
  }

  function report() {
    detachRequests();
    for (const item of active.values()) append({ ...item, ms: elapsed(item), state: 'unfinished' });
    const slowest = [...timings].sort((a, b) => b.ms - a.ms).slice(0, 10);
    return { timings, slowest, violations: timings.filter(item => item.ms > item.budgetMs || item.state === 'unfinished' || item.state === 'not ready') };
  }

  return { milestone, withoutRequests, pending: () => active.size, report,
    observe({ name, budgetMs, ms }) { append({ name, budgetMs, ms: rounded({ ms }), state: 'ready' }); } };
}

export async function firstPaint({ page, timeout }) {
  const paint = await page.waitForFunction(() => performance.getEntriesByName('first-paint', 'paint')[0]?.startTime, null, { timeout });
  try { return await paint.jsonValue(); } finally { await paint.dispose(); }
}

export function assertTimingBudget({ report }) {
  assert(!report.violations.length, 'Startup budgets exceeded: ' +
    report.violations.map(({ name, ms, budgetMs, state }) => name + ' ' + ms + 'ms / ' + budgetMs + 'ms (' + state + ')').join(', '));
}
