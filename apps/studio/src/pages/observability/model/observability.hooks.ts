import { useEffect, useState, type MouseEvent } from 'react';
import type { ObservabilitySummary, ObservabilityWindow, Outcome, TraceDetail } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import type { SortKey } from './observability.rules.js';

export type ObservabilityHost = { api: StudioApiPort; runtime: StudioRuntime };
export interface Loaded<T> { readonly value?: T; readonly failed: boolean; readonly loading: boolean; retry(): void }
type Read<T> = ((required: { signal: AbortSignal }) => Promise<Outcome<T>>) | undefined;

/** One read, repeated when `key` or a retry changes it. No `key` reads nothing. */
function useRead<T>(required: { runtime: StudioRuntime; key: string; read: Read<T> }): Loaded<T> {
  const { runtime, key, read } = required;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; value?: T; failed: boolean; loading: boolean }>({ key: '', failed: false, loading: false });
  useEffect(() => {
    if (!key || !read) return;
    const active = runtime.abort();
    setState(current => ({ key, value: current.key === key ? current.value : undefined, failed: current.key === key && current.failed, loading: true }));
    void read({ signal: active.signal }).then(result => {
      if (active.signal.aborted) return;
      setState({ key, value: result.ok ? result.value : undefined, failed: !result.ok, loading: false });
    }, () => {
      if (!active.signal.aborted) setState({ key, failed: true, loading: false });
    });
    return () => active.abort();
    // `read` is rebuilt on every render; `key` names what it reads.
  }, [runtime, key, attempt]);
  const current = state.key === key;
  return { value: current ? state.value : undefined, failed: current && state.failed, loading: Boolean(key) && (!current || state.loading),
    retry: () => setAttempt(count => count + 1) };
}

/** The clicked button's `data-value`; markup needs no handler per row. */
function chosen(event: MouseEvent<HTMLElement>): string { return event.currentTarget.dataset.value ?? ''; }

export function useObservability(host: ObservabilityHost) {
  const [window, setWindow] = useState<ObservabilityWindow>('24h');
  const [sort, setSort] = useState<SortKey>('p95Ms');
  const [group, setGroup] = useState('');
  const [traceId, setTraceId] = useState('');
  const [copied, setCopied] = useState(false);
  const api = host.api.observability;
  const summary = useRead<ObservabilitySummary>({ runtime: host.runtime, key: window,
    read: api && (({ signal }) => api.summary({ window, signal })) });
  const trace = useRead<TraceDetail>({ runtime: host.runtime, key: traceId,
    read: api && (({ signal }) => api.trace({ traceId, signal })) });
  return { window, sort, group, traceId, copied, summary, trace,
    chooseWindow: ({ value }: { value: string }) => setWindow(value as ObservabilityWindow),
    chooseSort: (event: MouseEvent<HTMLElement>) => setSort(chosen(event) as SortKey),
    chooseGroup: (event: MouseEvent<HTMLElement>) => { const next = chosen(event); setGroup(current => current === next ? '' : next); setTraceId(''); },
    chooseTrace: (event: MouseEvent<HTMLElement>) => { setTraceId(chosen(event)); setCopied(false); },
    copyTraceId: () => { void globalThis.navigator.clipboard?.writeText(traceId).then(() => setCopied(true), () => setCopied(false)); } };
}
export type ObservabilityModel = ReturnType<typeof useObservability>;
