import { useCallback, useEffect, useState } from 'react';
import { addonListSchema, type AddonKind, type AddonList, type Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from './index.js';
import { isSafeUiValue } from './validation.js';

export async function readInstalledAddons({ api, kind, cursor, signal }: {
  api: StudioApiPort; kind?: AddonKind; cursor?: string; signal?: AbortSignal;
}): Promise<Outcome<AddonList>> {
  if (!api.addons) return { ok: false, error: { code: 'unavailable', message: 'Add-ons are unavailable on this server.', retryable: false } };
  const result = await api.addons.list({ query: { kind, limit: 100, cursor }, signal });
  if (!result.ok) return result;
  const parsed = addonListSchema.safeParse(result.value);
  if (parsed.success && isSafeUiValue({ value: parsed.data, maxCharacters: 262144 })) return { ok: true, value: parsed.data };
  return { ok: false, error: { code: 'unavailable', message: 'Add-ons could not be loaded.', retryable: true } };
}

async function readCatalog({ api, signal }: { api: StudioApiPort; signal: AbortSignal }): Promise<AddonList['items']> {
  const items = new Map<string, AddonList['items'][number]>();
  const cursors = new Set<string | undefined>();
  let cursor: string | undefined;
  for (let page = 0; page < 100 && !cursors.has(cursor); page++) {
    if (signal.aborted) return [];
    cursors.add(cursor);
    const result = await readInstalledAddons({ api, cursor, signal });
    if (!result.ok) throw new Error(result.error.message);
    result.value.items.forEach(addon => items.set(addon.kind + ':' + addon.id, addon));
    if (!result.value.cursor) return [...items.values()];
    cursor = result.value.cursor;
  }
  throw new Error('Add-ons could not be loaded.');
}

/** The page and composer consume one workspace snapshot, including pages beyond the first. */
export function useInstalledAddons({ api, runtime, enabled, addonRevision }: {
  api: StudioApiPort; runtime: StudioRuntime; enabled: boolean; addonRevision?: number;
}) {
  const [items, setItems] = useState<AddonList['items']>([]);
  const [refresh, setRefresh] = useState(0);
  // True from the first render, so nobody reads the still-empty list as "nothing installed".
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  const reload = useCallback(() => setRefresh(version => version + 1), []);
  useEffect(() => {
    if (!enabled) return;
    const controller = runtime.abort();
    setLoading(true); setError('');
    void readCatalog({ api, signal: controller.signal }).then(addons => {
      if (controller.signal.aborted) return;
      setItems(addons); setLoading(false);
    }, () => {
      if (controller.signal.aborted) return;
      setError('Add-ons could not be loaded.'); setLoading(false);
    });
    return () => controller.abort();
  }, [api, runtime, enabled, addonRevision, refresh]);
  return { items, refresh: reload, loading, error };
}

export type InstalledAddons = ReturnType<typeof useInstalledAddons>;
