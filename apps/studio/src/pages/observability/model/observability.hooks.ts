import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import type { ObservabilitySummary, ObservabilityWindow, Outcome, TraceDetail } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { groupKey, type SortKey } from './observability.rules.js';

export type ObservabilityHost = { api: StudioApiPort; runtime: StudioRuntime };
export interface Loaded<T> { readonly value?: T; readonly failed: boolean; readonly loading: boolean; retry(): void }
type Read<T> = ((required: { signal: AbortSignal }) => Promise<Outcome<T>>) | undefined;

/** One read, repeated when `key` or a retry changes it. No `key` reads nothing. */
function useRead<T>(required: { runtime: StudioRuntime; key: string; read: Read<T> }): Loaded<T> {
  const { runtime, key, read } = required;
  const [attempt, setAttempt] = useState(0);
  // The read's identity includes its port and arguments, so renders alone never restart it.
  const request = useMemo(() => ({ runtime, key, read, attempt }), [runtime, key, read, attempt]);
  const [state, setState] = useState<{ request: typeof request; result?: Outcome<T> }>();
  useEffect(() => {
    if (!request.key || !request.read) return;
    const active = request.runtime.abort();
    const load = async () => {
      let result: Outcome<T> | undefined;
      try {
        result = await request.read!({ signal: active.signal });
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

export function useObservability(host: ObservabilityHost) {
  const [window, setWindow] = useState<ObservabilityWindow>('24h');
  const [sort, setSort] = useState<SortKey>('p95Ms');
  const api = host.api.observability;
  const runtime = host.runtime;
  const scope = useMemo(() => ({ api, runtime, window }), [api, runtime, window]);
  const [selection, setSelection] = useState<{ scope: typeof scope; group: string; traceId: string }>();
  const [copiedSelection, setCopiedSelection] = useState<typeof selection>();
  const group = selection?.scope === scope ? selection.group : '';
  const readSummary = useCallback<NonNullable<Read<ObservabilitySummary>>>(({ signal }) => api!.summary({ window, signal }), [api, window]);
  const summary = useRead({ runtime, key: window, read: api && readSummary });
  const selected = summary.value?.groups.find(item => groupKey({ group: item }) === group);
  const traceId = selection && selected?.slowest.some(entry => entry.traceId === selection.traceId) ? selection.traceId : '';
  const readTrace = useCallback<NonNullable<Read<TraceDetail>>>(({ signal }) => api!.trace({ traceId, signal }), [api, traceId]);
  const trace = useRead({ runtime, key: traceId, read: api && readTrace });
  const copied = Boolean(traceId) && copiedSelection === selection;
  return { window, sort, group, traceId, copied, summary, trace,
    chooseWindow: ({ value }: { value: string }) => setWindow(value as ObservabilityWindow),
    chooseSort: (event: MouseEvent<HTMLElement>) => setSort(chosen(event) as SortKey),
    chooseGroup: (event: MouseEvent<HTMLElement>) => { const next = chosen(event); setSelection({ scope, group: group === next ? '' : next, traceId: '' }); },
    chooseTrace: (event: MouseEvent<HTMLElement>) => { const next = chosen(event); setSelection({ scope, group, traceId: traceId === next ? '' : next }); },
    copyTraceId: () => { void globalThis.navigator.clipboard?.writeText(traceId).then(() => setCopiedSelection(selection), () => setCopiedSelection(current => current === selection ? undefined : current)); } };
}
export type ObservabilityModel = ReturnType<typeof useObservability>;
