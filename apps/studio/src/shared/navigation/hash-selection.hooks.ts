import { routeHref, studioBrowserNavigation } from './browser-route.js';
import { useSyncExternalStore } from 'react';

const subscribe: Parameters<typeof useSyncExternalStore>[0] = listener => {
  return studioBrowserNavigation({ host: window }).listen({ listener });
};

/** The navigation controller owns the page. Query parameters select content inside it. */
export function useHashSelection({ page, key }: { page: string; key: string }): string | null {
  return useSyncExternalStore(subscribe, () => {
    const { pathname, search } = window.location;
    return pathname === routeHref({ route: page }) ? new URLSearchParams(search).get(key) : null;
  }, () => null);
}
