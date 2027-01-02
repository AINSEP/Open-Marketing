/** Timed browser operations, API requests, page opens and vitals use the server's bounded span batches. */
import { apiFailureOutcome, browserSpanSchema, browserVitalsSchema, type BrowserSpan, type BrowserVitals } from '@open-marketing/contracts';
import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createSpanDelivery } from './delivery.js';

const maxMs = 3_600_000;
/** A finished page open waits this long for late vitals, then is sent. */
const holdMs = 5000;
/** The browser measures these once, from when the document was asked for. They say nothing about a page opened later. */
const documentLoadOnly: ReadonlySet<string> = new Set(['ttfbMs', 'fcpMs', 'lcpMs']);
/** Lost reports, counted apart: no free slot to send them in, or sending failed. */
const dropNames = ['capture.capacity', 'capture.dropped'] as const;
const vitalNames: ReadonlySet<string> = new Set(browserVitalsSchema.keyof().options);
interface SpanIds { readonly traceId: string; readonly spanId: string }
interface OpenPage extends SpanIds { pending: number }
type Outcome = BrowserSpan['outcome'];

export interface PageSpan {
  /** API calls started while this page was opening and not answered yet. */
  pending(): number;
  end(required: { outcome: Outcome; endedAt: number }): void;
}
export interface StudioObservability extends ObservabilityPort {
  /** Epoch milliseconds from the page's monotonic clock. */
  now(): number;
  /** `documentLoad` marks the open that the browser's own load timings belong to. */
  openPage(required: { page: string; startedAt: number }, optional?: { documentLoad?: boolean }): PageSpan;
  /** When the latest page open started, or 0 before the first one. */
  pageStartedAt(): number;
  flush(): void;
}

function traceparent(ids: SpanIds): string { return `00-${ids.traceId}-${ids.spanId}-01`; }

function callOutcome(required: { statusCode?: number; error?: unknown }): Outcome {
  // By name, not `instanceof Error`: a DOMException from another realm is not this realm's Error.
  const name = (required.error as { name?: unknown } | null | undefined)?.name;
  if (name === 'AbortError') return 'aborted';
  if (name === 'TimeoutError' || required.error === 'timeout') return 'timeout';
  if ('error' in required) return 'error';
  return (required.statusCode ?? 0) >= 400 ? apiFailureOutcome({ status: required.statusCode }) : 'ok';
}

/** @example const observability = createStudioObservability({ host: window, send: fetch, url });
 * @complexity O(1) per span. */
export function createStudioObservability(required: { host: Window; send: typeof fetch; url: string }): StudioObservability {
  const delivery = createSpanDelivery(required);
  const { host } = required;
  const dropped = { 'capture.capacity': 0, 'capture.dropped': 0 };
  let page: OpenPage | undefined;
  let active: SpanIds | undefined;
  /** A finished page open waits here, to carry the vitals seen while it showed. */
  let held: Extract<BrowserSpan, { name: 'page.open' }> | undefined;
  let holdTimer: number | undefined;
  let vitals: BrowserVitals = {};
  let latest = { startedAt: 0, documentLoad: false };
  const now = (): number => Math.round(host.performance.timeOrigin + host.performance.now());
  const elapsed = (input: { startedAt: number; endedAt: number }): number => Math.min(maxMs, Math.max(0, input.endedAt - input.startedAt));
  const hex = (input: { bytes: number }): string =>
    Array.from(host.crypto.getRandomValues(new Uint8Array(input.bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
  const ids = (input: { traceId: string | undefined }): SpanIds => ({ traceId: input.traceId ?? hex({ bytes: 16 }), spanId: hex({ bytes: 8 }) });

  /** One span the server would refuse rejects its whole batch, so each is checked first. */
  function emitDrops(): void {
    for (const label of dropNames) {
      const count = dropped[label];
      if (!count) continue;
      dropped[label] = 0;
      delivery.add({ span: { name: 'studio.dropped', label, count, startedAt: now(), durationMs: 0,
        traceparent: traceparent(ids({ traceId: page?.traceId })), outcome: 'ok' } });
    }
  }
  function add(input: { span: BrowserSpan }): void {
    emitDrops();
    if (browserSpanSchema.safeParse(input.span).success) delivery.add(input);
  }
  function release(): void {
    host.clearTimeout(holdTimer);
    if (held) add({ span: { ...held, ...(Object.keys(vitals).length > 0 && { vitals }) } });
    held = undefined;
  }

  const trackOutboundCall: ObservabilityPort['trackOutboundCall'] = ({ method, url }) => {
    const owner = page;
    const span = ids({ traceId: owner?.traceId });
    const startedAt = now();
    if (owner) owner.pending++;
    return {
      run(work) {
        const previous = active;
        active = span;
        try { return work(); } finally { active = previous; }
      },
      end(outcome) {
        if (owner) owner.pending--;
        add({ span: { name: 'api.call', label: `${method.toUpperCase()} ${new URL(url).pathname}`.slice(0, 208),
          traceparent: traceparent(span), ...(owner && { parentSpanId: owner.spanId }),
          startedAt, durationMs: elapsed({ startedAt, endedAt: now() }), outcome: callOutcome(outcome) } });
      },
    };
  };
  return {
    ...createNoopObservabilityPort({}),
    trackOutboundCall,
    trackOperation({ name }) {
      const owner = page;
      const span = ids({ traceId: owner?.traceId });
      const startedAt = now();
      let ended = false;
      return {
        run(work) {
          const before = active;
          active = span;
          try { return work(); } finally { active = before; }
        },
        end(result) {
          if (ended) return;
          ended = true;
          const outcome = result.outcome === 'timeout' ? 'timeout' : result.failed ? apiFailureOutcome({ code: result.outcome }) : 'ok';
          add({ span: { name: 'studio.operation', label: name, startedAt, durationMs: elapsed({ startedAt, endedAt: now() }),
            traceparent: traceparent(span), ...(owner && { parentSpanId: owner.spanId }), outcome } });
        },
      };
    },
    supportsMetric: true,
    /** `counter` values add up (long tasks); the others keep the largest value seen. A name this port does not
     * know is ignored: kept, it would make the server refuse the page's whole record. */
    metric({ name, value }, options) {
      const drop = dropNames.find(known => known === name);
      if (drop) { dropped[drop]++; return; }
      if (!vitalNames.has(name)) return;
      const key = name as keyof BrowserVitals;
      if (documentLoadOnly.has(key) && !latest.documentLoad) return;
      const before = vitals[key] ?? 0;
      const next = options?.kind === 'counter' ? before + value : Math.max(before, value);
      vitals = { ...vitals, [key]: Math.min(key === 'cls' ? 100 : maxMs, next) };
    },
    activeTraceparent: () => active && traceparent(active),
    now,
    pageStartedAt: () => latest.startedAt,
    openPage({ page: label, startedAt }, { documentLoad = false } = {}) {
      release();
      vitals = {};
      latest = { startedAt, documentLoad };
      const opened: OpenPage = { ...ids({ traceId: undefined }), pending: 0 };
      page = opened;
      let done = false;
      return {
        pending: () => opened.pending,
        end({ outcome, endedAt }) {
          if (done) return;
          done = true;
          if (page === opened) page = undefined;
          held = { name: 'page.open', label, traceparent: traceparent(opened), startedAt, durationMs: elapsed({ startedAt, endedAt }), outcome };
          holdTimer = host.setTimeout(release, holdMs);
        },
      };
    },
    flush() { release(); emitDrops(); delivery.flush(); },
  };
}
