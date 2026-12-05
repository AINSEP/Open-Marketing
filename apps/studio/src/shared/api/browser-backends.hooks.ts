import { useFetchQuery, useFetchQueryScope } from '@jini-ai/ui/fetch-query';
import type { StudioApiPort } from './types.js';

/** Fetch owner inventory on entry and when the user returns from installing a companion. */
export function useBrowserBackends({ api, enabled = true }: { api: StudioApiPort; enabled?: boolean }) {
  const { browserBackends } = api;
  const active = enabled && Boolean(browserBackends);
  const scope = useFetchQueryScope({ owner: api });
  const query = useFetchQuery({ key: ['browser', 'backends', scope], fetch: () => browserBackends!({}) },
    { enabled: active, staleTime: 0, refetchOnWindowFocus: true });
  if (!active || query.error) return [];
  if (query.data?.ok) return query.data.value.items;
  return query.status === 'loading' ? undefined : [];
}
