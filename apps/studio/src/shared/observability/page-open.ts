/** `page.open`: from the click (or first load) until the page's main content is drawn with data, or
 * its empty or error state. Ready means: no API call started by this open is waiting, and nothing in
 * the page says `aria-busy`. A page with its own late loading must set `aria-busy` while it loads. */
import type { PageSpan, StudioObservability } from './port.js';

const timeoutMs = 60_000;
const clickWindowMs = 1000;

export interface PageSource {
  getSnapshot(): string;
  subscribe(required: { listener: () => void }): () => void;
}
interface Opening { readonly span: PageSpan; readonly startedAt: number; readyAt?: number; frame?: number }
type ContentState = 'ok' | 'error' | undefined;

/** The wire label allows letters and hyphens only: `/settings/brand` becomes `settings-brand`. */
export function pageLabel(required: { page: string }): string {
  return required.page.replace(/^\//, '').replaceAll('/', '-').replace(/[^a-z-]/g, '') || 'workspaces';
}

/** `error` when the drawn page shows an error, `ok` otherwise, nothing while it still loads. */
function contentState(required: { doc: Document; selector: string }): ContentState {
  const content = required.doc.querySelector(required.selector);
  if (!content || content.querySelector('[aria-busy="true"]')) return undefined;
  return content.querySelector('[role="alert"]') ? 'error' : 'ok';
}

/** Returns the function that stops watching. `selector` is the page's main content element. */
export function watchPageOpens(required: { host: Window; observability: StudioObservability; pages: PageSource; selector: string }): () => void {
  const { host, observability, pages, selector } = required;
  const doc = host.document;
  let current = pages.getSnapshot();
  let opening: Opening | undefined;
  let clickedAt = 0;
  /** Left or hidden before it was ready. */
  function stop(): void {
    if (opening?.frame !== undefined) host.cancelAnimationFrame(opening.frame);
    finish({ outcome: 'aborted', endedAt: observability.now() });
  }
  function finish(input: { outcome: 'ok' | 'error' | 'timeout' | 'aborted'; endedAt: number }): void {
    opening?.span.end(input);
    opening = undefined;
  }
  /** Two ready frames in a row, so effects that run after the first draw can start their calls. */
  function settle(input: { open: Opening; state: ContentState }): void {
    const { open, state } = input;
    if (!state || open.span.pending() > 0) {
      open.readyAt = undefined;
      if (observability.now() - open.startedAt > timeoutMs) finish({ outcome: 'timeout', endedAt: observability.now() });
    } else if (open.readyAt === undefined) open.readyAt = observability.now();
    else finish({ outcome: state, endedAt: open.readyAt });
  }
  function check(): void {
    const open = opening;
    if (!open) return;
    settle({ open, state: contentState({ doc, selector }) });
    if (opening === open) open.frame = host.requestAnimationFrame(check);
  }
  function begin(input: { page: string; startedAt: number }, options: { documentLoad?: boolean } = {}): void {
    stop();
    if (doc.hidden) return; // A hidden tab draws no frames, so its timing would be wrong.
    opening = { span: observability.openPage({ page: pageLabel(input), startedAt: input.startedAt }, options), startedAt: input.startedAt };
    opening.frame = host.requestAnimationFrame(check);
  }
  function clicked(event: Event): void { clickedAt = Math.round(host.performance.timeOrigin + event.timeStamp); }
  function hidden(): void { if (doc.hidden) stop(); }
  const unsubscribe = pages.subscribe({ listener: () => {
    const page = pages.getSnapshot();
    if (page === current) return;
    current = page;
    const now = observability.now();
    begin({ page, startedAt: now - clickedAt < clickWindowMs ? clickedAt : now });
  } });
  doc.addEventListener('click', clicked, true);
  doc.addEventListener('visibilitychange', hidden);
  begin({ page: current, startedAt: Math.round(host.performance.timeOrigin) }, { documentLoad: true });
  return () => {
    unsubscribe();
    doc.removeEventListener('click', clicked, true);
    doc.removeEventListener('visibilitychange', hidden);
    stop();
  };
}
