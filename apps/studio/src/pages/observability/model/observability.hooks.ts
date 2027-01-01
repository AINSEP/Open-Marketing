import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ComponentProps, type MouseEvent } from 'react';
import type { ObservabilityPage as DiagnosticsModule } from '@jini-ai/observability/react';
import type { ObservabilityScope } from '@jini-ai/core/contracts/observability-module';
import type { ObservabilitySummary, ObservabilityWindow, Outcome, TraceDetail } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { currentRoute, goToRoute, routeReplacedEvent } from '../../../shared/ui/route-location.js';
import { withPageNames } from './page-names.js';
import { addressRoute, exampleKeys, groupKey, pageAddress, rowsAtOnce, stepsAtOnce, windowOf, type SortKey } from './observability.rules.js';

export type ObservabilityHost = { api: StudioApiPort; runtime: StudioRuntime };
export interface Loaded<T> { readonly value?: T; readonly failed: boolean; readonly loading: boolean; retry(): void }
type Read<T, Stamp = undefined> = ((required: { signal: AbortSignal; stamp: Stamp | undefined }) => Promise<Outcome<T>>) | undefined;

/** One read, repeated when `key`, a retry or a new `stamp` changes it; a new stamp keeps the shown answer meanwhile.
 * No `key` reads nothing. */
function useRead<T, Stamp>(required: { runtime: StudioRuntime; key: string; read: Read<T, Stamp> }, optional: { stamp?: Stamp | undefined } = {}): Loaded<T> {
  const { runtime, key, read } = required;
  const { stamp } = optional;
  const [attempt, setAttempt] = useState(0);
  // The read's identity includes its port and arguments, so renders alone never restart it.
  const request = useMemo(() => ({ runtime, key, read, attempt, stamp }), [runtime, key, read, attempt, stamp]);
  const [state, setState] = useState<{ request: typeof request; result?: Outcome<T> }>();
  useEffect(() => {
    if (!request.key || !request.read) return;
    const active = request.runtime.abort();
    const load = async () => {
      let result: Outcome<T> | undefined;
      try {
        result = await request.read!({ signal: active.signal, stamp: request.stamp });
      } catch {
        // A rejected transport uses the same retry UI as a failed outcome.
      }
      if (!active.signal.aborted) setState({ request, result });
    };
    void load();
    return () => active.abort();
  }, [request]);
  const current = state?.request === request;
  const sameRead = state?.request.read === read && state?.request.runtime === runtime && state?.request.key === key;
  return { value: sameRead && state?.result?.ok ? state.result.value : undefined, failed: Boolean(key) && (!read || (sameRead && !state?.result?.ok)),
    loading: Boolean(key && read) && !current, retry: () => setAttempt(count => count + 1) };
}

/** The clicked button's `data-value`; markup needs no handler per row. */
function chosen(event: MouseEvent<HTMLElement>): string { return event.currentTarget.dataset.value ?? ''; }

/** One stable host for the panels the shared page mounts, so they do not restart their reads on every render. */
export function useDiagnosticHost(host: ObservabilityHost): ObservabilityHost {
  const { api, runtime } = host;
  return useMemo(() => ({ api, runtime }), [api, runtime]);
}

export function useNamedDiagnosticPages({ data, t }: Parameters<typeof withPageNames>[0]) {
  return useMemo(() => withPageNames({ data, t }), [data, t]);
}

const subscribeRoute: Parameters<typeof useSyncExternalStore>[0] = changed => {
  window.addEventListener('hashchange', changed);
  window.addEventListener(routeReplacedEvent, changed);
  return () => {
    window.removeEventListener('hashchange', changed);
    window.removeEventListener(routeReplacedEvent, changed);
  };
};
const routeNow = () => currentRoute();

const openAddress: NonNullable<ComponentProps<typeof DiagnosticsModule>['onTabChange']> = address =>
  goToRoute({ route: addressRoute({ route: currentRoute(), address }) }, { replace: true });

/** The open tab of the shared page, kept in the address so a saved or shared link opens it. */
export function usePageAddress() {
  const route = useSyncExternalStore(subscribeRoute, routeNow);
  return { address: pageAddress({ route }), openAddress };
}

/** `header` is the shared page's time range and Refresh; without it this view keeps its own. */
export function useObservability(host: ObservabilityHost, optional: { header?: ObservabilityScope | undefined } = {}) {
  const [ownWindow, setWindow] = useState<ObservabilityWindow>('24h');
  const window = windowOf({ rangeId: optional.header?.rangeId }) ?? ownWindow;
  const appVersion = optional.header?.appVersion;
  const [sort, setSort] = useState<SortKey>('p95Ms');
  const api = host.api.observability;
  const runtime = host.runtime;
  const scope = useMemo(() => ({ api, runtime, window, appVersion }), [api, runtime, window, appVersion]);
  const [selection, setSelection] = useState<{ scope: typeof scope; group: string; example: string; steps: number }>();
  const [copiedSelection, setCopiedSelection] = useState<typeof selection>();
  const group = selection?.scope === scope ? selection.group : '';
  const readSummary = useCallback<NonNullable<Read<ObservabilitySummary, ObservabilityScope>>>(({ signal, stamp }) =>
    api!.summary({ window, ...(appVersion !== undefined && { appVersion }), ...(stamp && { since: stamp.since, until: stamp.until }),
      signal }), [api, window, appVersion]);
  const summary = useRead({ runtime, key: window, read: api && readSummary }, { stamp: optional.header });
  const selected = summary.value?.groups.find(item => groupKey({ group: item }) === group);
  const examples = exampleKeys({ entries: selected?.slowest ?? [] });
  const chosenIndex = examples.indexOf(selection?.example ?? '');
  const example = examples[chosenIndex] ?? '';
  const traceId = selected?.slowest[chosenIndex]?.traceId ?? '';
  const steps = selection?.steps ?? stepsAtOnce;
  const readTrace = useCallback<NonNullable<Read<TraceDetail>>>(({ signal }) => api!.trace({ traceId, signal }), [api, traceId]);
  const trace = useRead({ runtime, key: traceId, read: api && readTrace });
  const copied = Boolean(traceId) && copiedSelection === selection;
  return { window, sort, group, example, traceId, steps, copied, summary, trace,
    chooseWindow: ({ value }: { value: string }) => setWindow(value as ObservabilityWindow),
    chooseSort: (event: MouseEvent<HTMLElement>) => setSort(chosen(event) as SortKey),
    chooseGroup: (event: MouseEvent<HTMLElement>) => { const next = chosen(event); setSelection({ scope, group: group === next ? '' : next, example: '', steps: stepsAtOnce }); },
    chooseExample: (event: MouseEvent<HTMLElement>) => { const next = chosen(event); setSelection({ scope, group, example: example === next ? '' : next, steps: stepsAtOnce }); },
    showMoreSteps: () => setSelection(current => current && { ...current, steps: current.steps + stepsAtOnce }),
    copyTraceId: () => { void globalThis.navigator.clipboard?.writeText(traceId).then(() => setCopiedSelection(selection), () => /* Clear the copied indicator only for the selection that failed. */ setCopiedSelection(current => current === selection ? undefined : current)); } };
}
export type ObservabilityModel = ReturnType<typeof useObservability>;

/** A long table shows its first rows, and more on request. */
export function useShownRows() {
  const [shown, setShown] = useState(rowsAtOnce);
  return { shown, showMore: () => setShown(count => count + rowsAtOnce) };
}
