import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectorGrant, Outcome } from '@open-marketing/contracts';
import type { StudioApiPort } from '../../../shared/api/index.js';
import { formatDateTime } from '../../../shared/ui/format-date.js';

export function useConnectorGrants({ grants, locale }: { grants: NonNullable<StudioApiPort['connectorGrants']>; locale: string }) {
  const [items, setItems] = useState<ConnectorGrant[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const active = useRef<AbortController | null>(null);

  const load = useCallback(async (input: { work?(signal: AbortSignal): Promise<Outcome<unknown>> } = {}) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError(false);
    try {
      const changed = await input.work?.(signal);
      if (changed && !changed.ok) throw changed.error;
      const result = await grants.list({ signal });
      if (signal.aborted) return;
      if (result.ok) setItems(result.value);
      else setError(true);
    } catch {
      if (!signal.aborted) setError(true);
    } finally {
      if (!signal.aborted) {
        active.current = null;
        setBusy(false);
      }
    }
  }, [grants]);

  const refresh = useCallback(() => { void load(); }, [load]);
  useEffect(() => {
    const mounted = new AbortController();
    queueMicrotask(() => { if (!mounted.signal.aborted) refresh(); });
    return () => {
      mounted.abort();
      active.current?.abort();
      active.current = null;
    };
  }, [refresh]);

  return { refresh, busy, error, rows: items.map(item => ({
    ...item, expires: formatDateTime({ value: item.expiresAt, locale }), disabled: busy || error,
    revoke: () => { void load({ work: signal => grants.revoke({ operationId: item.operationId, signal }) }); },
  })) };
}
