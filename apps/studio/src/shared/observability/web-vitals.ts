/** TTFB, FCP, LCP, INP, CLS and long tasks through PerformanceObserver, recorded as port metrics
 * named after the fields of the wire's vitals object. */
import type { StudioObservability } from './port.js';

type ShiftEntry = PerformanceEntry & { readonly value: number; readonly hadRecentInput: boolean };
type InteractionEntry = PerformanceEntry & { readonly interactionId?: number };
type NavigationEntry = PerformanceEntry & { readonly responseStart?: number };

/** Returns the function that stops observing. */
export function watchWebVitals(required: { host: Window & typeof globalThis;
  observability: Pick<StudioObservability, 'metric' | 'pageStartedAt'> }): () => void {
  const observers: PerformanceObserver[] = [];
  let session = { sum: 0, first: 0, last: 0, page: 0 };
  const record = (input: { name: string; value: number }): void => { void required.observability.metric(input); };
  /** CLS is the worst burst of shifts on one page: less than 1 s apart and at most 5 s long. */
  function shift(input: { entry: ShiftEntry }): void {
    const { entry } = input;
    const page = required.observability.pageStartedAt();
    // A shift from before this page opened was reported late and belongs to the page showing then.
    if (entry.hadRecentInput || required.host.performance.timeOrigin + entry.startTime < page) return;
    const joins = page === session.page && entry.startTime - session.last < 1000 && entry.startTime - session.first < 5000;
    session = joins ? { sum: session.sum + entry.value, first: session.first, last: entry.startTime, page }
      : { sum: entry.value, first: entry.startTime, last: entry.startTime, page };
    record({ name: 'cls', value: session.sum });
  }
  function observe(input: { options: PerformanceObserverInit & { durationThreshold?: number }; take(required: { entry: PerformanceEntry }): void }): void {
    try {
      const observer = new required.host.PerformanceObserver(list => { for (const entry of list.getEntries()) input.take({ entry }); });
      observer.observe(input.options);
      observers.push(observer);
    } catch { /* This browser does not measure this entry type. */ }
  }
  observe({ options: { type: 'navigation', buffered: true },
    take: ({ entry }) => record({ name: 'ttfbMs', value: (entry as NavigationEntry).responseStart ?? 0 }) });
  observe({ options: { type: 'paint', buffered: true },
    take: ({ entry }) => { if (entry.name === 'first-contentful-paint') record({ name: 'fcpMs', value: entry.startTime }); } });
  observe({ options: { type: 'largest-contentful-paint', buffered: true },
    take: ({ entry }) => record({ name: 'lcpMs', value: entry.startTime }) });
  observe({ options: { type: 'layout-shift', buffered: true }, take: ({ entry }) => shift({ entry: entry as ShiftEntry }) });
  // The slowest interaction; the standard only discards outliers past 50 interactions.
  observe({ options: { type: 'event', buffered: true, durationThreshold: 40 },
    take: ({ entry }) => { if ((entry as InteractionEntry).interactionId) record({ name: 'inpMs', value: entry.duration }); } });
  observe({ options: { type: 'longtask', buffered: true },
    take: ({ entry }) => { void required.observability.metric({ name: 'longTaskMs', value: entry.duration }, { kind: 'counter' }); } });
  return () => { for (const observer of observers) observer.disconnect(); };
}
