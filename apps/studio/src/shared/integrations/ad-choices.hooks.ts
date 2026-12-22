/** Ad account, audience and campaign names, read only when a form needs that list. */
import { useEffect, useState } from 'react';
import { adChoicesOutputSchema } from '@open-marketing/contracts';
import type { z } from 'zod';
import type { StudioApiPort, StudioRuntime } from '../api/index.js';

export type AdChoiceQuery = { pluginId: string; connectionId: string; accountId: string | null; kind: 'account' | 'audience' | 'campaign' };
export type AdChoiceList = z.infer<typeof adChoicesOutputSchema>;
export type AdChoices = { status: 'idle' | 'loading' | 'failed' | 'ready'; items: AdChoiceList['items']; hasMore: boolean };
type Scope = { api: StudioApiPort; runtime: StudioRuntime };
type Read = Scope & { query: AdChoiceQuery };
type Loaded = { key: string; list: AdChoiceList | null };

const keptMs = 5 * 60000;
const timeLimitMs = 15000;
/** A typed account number settles before its lists are read. */
const settleMs = 400;
const caches = new WeakMap<StudioApiPort, Map<string, { at: number; list: Promise<AdChoiceList | null> }>>();

async function callChoices({ api, runtime, query, signal }: Read & { signal: AbortSignal }): Promise<AdChoiceList | null> {
  const result = await api.tool?.({ call: { name: 'om_ad_choices', operationId: runtime.ids.next({}), input: query }, signal });
  if (!result?.ok || result.value.status !== 'completed') return null;
  return adChoicesOutputSchema.safeParse(result.value.output).data ?? null;
}

function limitedChoices(required: Read): Promise<AdChoiceList | null> {
  const { timers } = required.runtime;
  const controller = required.runtime.abort();
  return new Promise(resolve => {
    const handle = timers.schedule({ delayMs: timeLimitMs, callback: () => { controller.abort(); resolve(null); } });
    const finish = (list: AdChoiceList | null) => { timers.cancel({ handle }); resolve(list); };
    void callChoices({ ...required, signal: controller.signal }).then(finish, () => finish(null));
  });
}

/** A list is kept for a few minutes, so page visits do not ask the platform again; a failure is never kept. */
export function readAdChoices(required: Read): Promise<AdChoiceList | null> {
  const cache = caches.get(required.api) ?? new Map<string, { at: number; list: Promise<AdChoiceList | null> }>();
  caches.set(required.api, cache);
  const key = JSON.stringify(required.query);
  const now = required.runtime.clock.now({});
  const kept = cache.get(key);
  if (kept && now - kept.at < keptMs) return kept.list;
  const list = limitedChoices(required).then(result => {
    if (!result) cache.delete(key);
    return result;
  });
  cache.set(key, { at: now, list });
  return list;
}

function choiceState({ key, loaded }: { key: string; loaded: Loaded | null }): AdChoices {
  const none = { items: [], hasMore: false };
  if (!key) return { status: 'idle', ...none };
  if (loaded?.key !== key) return { status: 'loading', ...none };
  return loaded.list ? { status: 'ready', ...loaded.list } : { status: 'failed', ...none };
}

/** A null query loads nothing. @example const audiences = useAdChoices({ api, runtime, query }) */
export function useAdChoices({ api, runtime, query }: Scope & { query: AdChoiceQuery | null }): AdChoices {
  const key = query ? JSON.stringify(query) : '';
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const load = async () => {
      const list = await readAdChoices({ api, runtime, query: JSON.parse(key) as AdChoiceQuery });
      if (live) setLoaded({ key, list });
    };
    const handle = runtime.timers.schedule({ delayMs: settleMs, callback: () => void load() });
    return () => { live = false; runtime.timers.cancel({ handle }); };
  }, [api, runtime, key]);
  return choiceState({ key, loaded });
}
