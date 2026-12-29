import { browserSpanBatchMaxSpans, type BrowserSpan } from '@open-marketing/contracts';

const queueLimit = 500;
const delayMs = 1000;
const idleTimeoutMs = 2000;

export interface SpanDelivery {
  add(required: { span: BrowserSpan }): void;
  /** Send everything now; used when the page is hidden. */
  flush(): void;
}

/** Bounded, best-effort delivery: batches while the browser is idle, drops the oldest spans past the
 * limit, and never retries, throws or delays the caller. `send` must be the untraced fetch.
 * @complexity O(1) per span; at most 500 retained spans. */
export function createSpanDelivery(required: { host: Window; send: typeof fetch; url: string }): SpanDelivery {
  const queue: BrowserSpan[] = [];
  let scheduled = false;
  let sending = false;
  async function post(input: { spans: readonly BrowserSpan[]; leaving?: boolean }): Promise<void> {
    try {
      // keepalive lets the request finish after the tab is closed. Only that last send uses it: the
      // browser does not reliably report the end of a keepalive request.
      const answer = await required.send(required.url, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ spans: input.spans }), credentials: 'same-origin', ...(input.leaving && { keepalive: true }) });
      // An unread answer can leave the request open. Cancel the unused receipt without buffering.
      await answer.body?.cancel();
    } catch { /* Lost measurements never affect the app. */ }
  }
  function sent(): void { sending = false; schedule(); }
  function sendNext(): void {
    scheduled = false;
    if (sending || !queue.length) return;
    sending = true;
    void post({ spans: queue.splice(0, browserSpanBatchMaxSpans) }).then(sent);
  }
  function whenIdle(): void {
    if (typeof required.host.requestIdleCallback === 'function') required.host.requestIdleCallback(sendNext, { timeout: idleTimeoutMs });
    else sendNext();
  }
  function schedule(): void {
    if (scheduled || sending || !queue.length) return;
    scheduled = true;
    required.host.setTimeout(whenIdle, delayMs);
  }
  return {
    add({ span }) {
      queue.push(span);
      if (queue.length > queueLimit) queue.shift();
      schedule();
    },
    flush() { while (queue.length) void post({ spans: queue.splice(0, browserSpanBatchMaxSpans), leaving: true }); },
  };
}
