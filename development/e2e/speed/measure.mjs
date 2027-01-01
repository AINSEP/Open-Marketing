// One page open: the app's own `page.open` span says when the page is usable; the browser lists its requests.
import { setTimeout as sleep } from 'node:timers/promises';
import { routeLabel } from '../../../apps/server/dist/observability/route-label.js';

const usableTimeoutMs = 30_000;
const quietMs = 300;
const quietTimeoutMs = 10_000;
// Long-lived streams never finish, and the span upload is the measuring itself.
const ignored = /\/(?:stream|events)$|\/observability\//;

// Only short identifiers leave a request or response body: a tool's name and an error code.
const identifier = ({ value }) => typeof value === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(value) ? value : undefined;
const toolCall = ({ path }) => path === '/api/tools/call';

/** The tool a call names, never its arguments. */
function toolName({ request }) {
  try {
    const body = request.postDataJSON();
    return identifier({ value: body?.call?.name ?? body?.name });
  } catch { /* Non-JSON traffic carries no measurable tool identifier. */ return undefined; }
}

async function toolErrorCode({ request }) {
  try {
    const body = await (await request.response()).json();
    return identifier({ value: body?.error?.code ?? body?.value?.error?.code });
  } catch { /* Unreadable responses provide no structured error code for timing. */ return undefined; }
}

function requestRecord({ request, failed }) {
  const path = new URL(request.url()).pathname;
  const tool = toolCall({ path }) ? toolName({ request }) : undefined;
  const ms = request.timing().responseEnd;
  // Leaving a page aborts what it was still loading; that is not a failure.
  const cancelled = failed && !!request.failure()?.errorText.includes('ERR_ABORTED');
  const record = { label: [routeLabel({ method: request.method(), path }), tool].filter(Boolean).join(' '),
    ms: ms < 0 ? null : Math.round(ms), failed: failed && !cancelled, cancelled };
  if (!failed && toolCall({ path })) void toolErrorCode({ request }).then(code => { if (code) record.error = code; });
  return record;
}

/** @param {{ page: import('playwright-core').Page }} required */
export function requestLog({ page }) {
  const pending = new Set();
  let done = [];
  let lastEnd = 0;
  const wanted = ({ request }) => {
    const url = new URL(request.url());
    return url.protocol.startsWith('http') && !ignored.test(url.pathname);
  };
  page.on('request', request => { if (wanted({ request })) pending.add(request); });
  const finish = ({ request, failed }) => {
    if (!pending.delete(request)) return;
    lastEnd = Date.now();
    done.push(requestRecord({ request, failed }));
  };
  page.on('requestfinished', request => finish({ request, failed: false }));
  page.on('requestfailed', request => finish({ request, failed: true }));
  return {
    reset() { pending.clear(); done = []; lastEnd = 0; },
    taken: () => done,
    lastEnd: () => lastEnd,
    async quiet() {
      const until = Date.now() + quietTimeoutMs;
      while (Date.now() < until) {
        if (!pending.size && Date.now() - lastEnd >= quietMs) return true;
        await sleep(50);
      }
      return false;
    },
  };
}

/** The finished `page.open` span that started after `since`; an aborted one is a redirect on the way. */
function openedSince({ db, since }) {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='spans'").get();
  return table && db.prepare(`SELECT started_at, ended_at, outcome FROM spans WHERE name = 'page.open'
    AND started_at >= ? AND ended_at IS NOT NULL AND outcome <> 'aborted' ORDER BY started_at DESC LIMIT 1`).get(since);
}

/** `pagehide` makes Studio send its queued timings now instead of after its few seconds' wait. */
async function usable({ page, db, since }) {
  const until = Date.now() + usableTimeoutMs;
  while (Date.now() < until) {
    await page.evaluate(() => dispatchEvent(new Event('pagehide'))).catch(() => { /* The page may already be closing when its last timings are flushed. */ });
    const span = openedSince({ db: db(), since });
    if (span) return span;
    await sleep(100);
  }
  return undefined;
}

/** `go` navigates and returns the time it started, in epoch milliseconds. */
export async function measureOpen({ page, db, log, go }) {
  log.reset();
  const since = await go();
  const span = await usable({ page, db, since });
  const settled = await log.quiet();
  return {
    outcome: span ? span.outcome : 'never usable',
    usableMs: span ? span.ended_at - span.started_at : null,
    // Catches content that keeps loading after the page calls itself ready, such as an editor in a frame.
    quietMs: settled && log.lastEnd() ? Math.max(0, log.lastEnd() - since) : null,
    requests: log.taken(),
  };
}

/** In-app navigation, on the page's own clock.
 * @param {{ page: import('playwright-core').Page, hash: string }} required */
export const warmGo = ({ page, hash }) => () => page.evaluate(next => {
  const started = Math.round(performance.timeOrigin + performance.now());
  location.hash = next;
  return started;
}, hash);
