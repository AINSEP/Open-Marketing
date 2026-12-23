import { watchPageOpens, type PageSource } from './page-open.js';
import type { StudioObservability } from './port.js';
import { watchWebVitals } from './web-vitals.js';

/** Starts page timing and web vitals, and sends what is queued when the page is hidden or closed.
 * Returns the function that stops all of it. */
export function startBrowserTelemetry(required: { host: Window & typeof globalThis; observability: StudioObservability; pages: PageSource; selector: string }): () => void {
  const { host, observability } = required;
  const stopVitals = watchWebVitals({ host, observability });
  const stopPages = watchPageOpens(required);
  function leave(): void { observability.flush(); }
  function hidden(): void { if (host.document.visibilityState === 'hidden') leave(); }
  host.document.addEventListener('visibilitychange', hidden);
  host.addEventListener('pagehide', leave);
  return () => {
    host.document.removeEventListener('visibilitychange', hidden);
    host.removeEventListener('pagehide', leave);
    stopPages();
    stopVitals();
    observability.flush();
  };
}
