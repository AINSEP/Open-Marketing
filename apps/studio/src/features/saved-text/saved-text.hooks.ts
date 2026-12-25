import { useEffect, useState } from 'react';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { savedTextPage } from './model.js';

export function useSavedText({ api, runtime }: { api: StudioApiPort; runtime: StudioRuntime }) {
  const [request, setRequest] = useState<{ cursor?: string }>({});
  const [page, setPage] = useState<ReturnType<typeof savedTextPage.parse>>();
  const [state, setState] = useState<'loading' | 'failed' | 'ready'>('loading');

  useEffect(() => {
    const controller = runtime.abort();
    const { signal } = controller;
    async function load() {
      try {
        const result = await api.tool?.({ call: { name: 'om_copy_list', input: { limit: 20, ...request }, operationId: runtime.ids.next({}) }, signal });
        if (signal.aborted) return;
        const parsed = savedTextPage.safeParse(result?.ok && result.value.status === 'completed' ? result.value.output : undefined);
        if (parsed.success) { setPage(parsed.data); setState('ready'); }
        else setState('failed');
      } catch {
        if (!signal.aborted) setState('failed');
      }
    }
    setPage(undefined);
    setState('loading');
    void load();
    return () => controller.abort();
  }, [api, runtime, request]);

  const refresh = () => setRequest({});
  const retry = () => setRequest({ ...request });
  const next = () => { if (page?.cursor) setRequest({ cursor: page.cursor }); };
  return { state, page, refresh, retry, next };
}

export function useCopySavedText({ text }: { text: string }) {
  const [status, setStatus] = useState<'copied' | 'failed'>();
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('copied');
    } catch { setStatus('failed'); }
  }
  return { status, copy };
}
