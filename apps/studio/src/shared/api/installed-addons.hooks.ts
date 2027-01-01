import { useCallback, useEffect, useMemo, useState } from 'react';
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

const emptyCatalog: AddonList['items'] = [];

/** The page and composer consume one workspace snapshot, including pages beyond the first. */
export function useInstalledAddons({ api, runtime, enabled, addonRevision }: {
  api: StudioApiPort; runtime: StudioRuntime; enabled: boolean; addonRevision?: number;
}) {
  const [refresh, setRefresh] = useState(0);
  const host = useMemo(() => ({ api, runtime }), [api, runtime]);
  const request = useMemo(() => ({ host, enabled, addonRevision, refresh }), [host, enabled, addonRevision, refresh]);
  const [snapshot, setSnapshot] = useState<{ request: typeof request; items: AddonList['items']; error: string }>();
  const reload = useCallback(() => setRefresh(version => version + 1), []);
  useEffect(() => {
    if (!request.enabled) return;
    const controller = request.host.runtime.abort();
    void readCatalog({ api: request.host.api, signal: controller.signal }).then(items => {
      if (!controller.signal.aborted) setSnapshot({ request, items, error: '' });
    }, () => { /* A stale rejection must not overwrite a newer catalog. */
      if (controller.signal.aborted) return;
      setSnapshot(previous => ({ request, items: previous?.request.host === request.host ? previous.items : emptyCatalog,
        error: 'Add-ons could not be loaded.' }));
    });
    return () => controller.abort();
  }, [request]);
  // Keep usable entries during a same-host refresh, while the active request owns loading and errors.
  const items = enabled && snapshot?.request.host === host ? snapshot.items : emptyCatalog;
  // True from the first render, so nobody reads the still-empty list as "nothing installed".
  const loading = enabled && snapshot?.request !== request;
  const error = snapshot?.request === request ? snapshot.error : '';
  return { items, refresh: reload, loading, error };
}

export type InstalledAddons = ReturnType<typeof useInstalledAddons>;

/** A failed page request alone cannot establish whether its plugin is disabled. */
export async function pagePluginOff(input: { api: StudioApiPort; signal: AbortSignal; id: string; error: import('@open-marketing/contracts').AppError }) {
  if (input.error.code !== 'invalid_input' && input.error.code !== 'unavailable') return false;
  try {
    const items = await readCatalog(input);
    return items.some(item => item.kind === 'agent-plugin' && item.id === input.id && !item.enabled);
  } catch {
    // Without a catalog verdict, keep the original page failure and its retry action.
    return false;
  }
}
