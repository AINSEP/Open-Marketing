/** Ad account, audience and campaign names, read only when a form needs that list. */
import { useEffect, useState } from 'react';
import { adChoicesOutputSchema } from '@open-marketing/contracts';
import type { z } from 'zod';
import type { StudioApiPort, StudioRuntime } from '../api/index.js';

export type AdChoiceQuery = { pluginId: string; connectionId: string; accountId: string | null; kind: 'account' | 'audience' | 'campaign' };
export type AdChoiceList = z.infer<typeof adChoicesOutputSchema>;
/** `reason` is what the platform's plugin asked the person to do before it can list or check ad accounts. */
export type AdChoices = { status: 'idle' | 'loading' | 'failed' | 'ready'; items: AdChoiceList['items']; hasMore: boolean; reason?: string };
type Refusal = { reason: string };
type Answer = AdChoiceList | Refusal | null;
type Scope = { api: StudioApiPort; runtime: StudioRuntime };
type Read = Scope & { query: AdChoiceQuery };
type Loaded = { key: string; answer: Answer };

const keptMs = 5 * 60000;
const timeLimitMs = 15000;
/** A typed account number settles before its lists are read. */
const settleMs = 400;
const caches = new WeakMap<StudioApiPort, Map<string, { at: number; list: Promise<Answer> }>>();

async function callChoices({ api, runtime, query, signal }: Read & { signal: AbortSignal }): Promise<Answer> {
  const result = await api.tool?.({ call: { name: 'om_ad_choices', operationId: runtime.ids.next({}), input: query }, signal });
  if (!result) return null;
  // Only invalid_input is written for the person; other messages are for developers and get the translated sentence.
  if (!result.ok) return query.kind === 'account' && result.error.code === 'invalid_input' ? { reason: result.error.message } : null;
  if (result.value.status !== 'completed') return null;
  return adChoicesOutputSchema.safeParse(result.value.output).data ?? null;
}

function limitedChoices(required: Read): Promise<Answer> {
  const { timers } = required.runtime;
  const controller = required.runtime.abort();
  return new Promise(resolve => {
    const handle = timers.schedule({ delayMs: timeLimitMs, callback: () => { controller.abort(); resolve(null); } });
    const finish = (list: Answer) => { timers.cancel({ handle }); resolve(list); };
    void callChoices({ ...required, signal: controller.signal }).then(finish, () => finish(null));
  });
}

/** A list is kept for a few minutes, so page visits do not ask the platform again; a failure is never kept. */
export function readAdChoices(required: Read): Promise<Answer> {
  const cache = caches.get(required.api) ?? new Map<string, { at: number; list: Promise<Answer> }>();
  caches.set(required.api, cache);
  const key = JSON.stringify(required.query);
  const now = required.runtime.clock.now({});
  const kept = cache.get(key);
  if (kept && now - kept.at < keptMs) return kept.list;
  const list = limitedChoices(required).then(result => {
    if (!result || 'reason' in result) cache.delete(key);
    return result;
  });
  cache.set(key, { at: now, list });
  return list;
}

function choiceState({ key, loaded }: { key: string; loaded: Loaded | null }): AdChoices {
  const none = { items: [], hasMore: false };
  if (!key) return { status: 'idle', ...none };
  if (loaded?.key !== key) return { status: 'loading', ...none };
  const { answer } = loaded;
  if (!answer) return { status: 'failed', ...none };
  return 'reason' in answer ? { status: 'failed', ...none, reason: answer.reason } : { status: 'ready', ...answer };
}

/** A null query loads nothing. @example const audiences = useAdChoices({ api, runtime, query }) */
export function useAdChoices({ api, runtime, query }: Scope & { query: AdChoiceQuery | null }): AdChoices {
  const key = query ? JSON.stringify(query) : '';
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const load = async () => {
      const answer = await readAdChoices({ api, runtime, query: JSON.parse(key) as AdChoiceQuery });
      if (live) setLoaded({ key, answer });
    };
    const handle = runtime.timers.schedule({ delayMs: settleMs, callback: () => void load() });
    return () => { live = false; runtime.timers.cancel({ handle }); };
  }, [api, runtime, key]);
  return choiceState({ key, loaded });
}

type Connection = { pluginId: string; connectionId: string };

/** A typed account ID that no list shows is checked by the same account read, filtered to that ID. It links nothing. */
export function useAccountCheck({ api, runtime, connection, accounts, accountId }: Scope & {
  connection: Connection | null; accounts: AdChoices; accountId: string }): AdChoices {
  const answered = accounts.status === 'failed' || accounts.status === 'ready';
  const unlisted = answered && !accounts.items.some(item => item.id === accountId);
  const query = connection && accountId && unlisted ? { ...connection, accountId, kind: 'account' as const } : null;
  return useAdChoices({ api, runtime, query });
}

export type Translate = (key: string, params?: Record<string, string>) => string;

/** What to say under a typed account ID; empty when there is nothing to check. */
export function accountCheckSentence({ check, accountId, translate }: { check: AdChoices; accountId: string; translate: Translate }): string {
  if (check.status === 'idle') return '';
  if (check.status === 'loading') return translate('Loading…');
  if (check.status === 'failed') return check.reason ?? translate('The account could not be checked.');
  const found = check.items.find(item => item.id === accountId);
  return found ? translate('Account found: {name}', { name: found.label }) : translate('This sign-in cannot find that account. Check the number.');
}
