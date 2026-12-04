import { useSyncExternalStore } from 'react';

const subscribe: Parameters<typeof useSyncExternalStore>[0] = listener => {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
};

/** The navigation controller owns the page. Query parameters select content inside it. */
export function useHashSelection({ page, key }: { page: string; key: string }): string | null {
  return useSyncExternalStore(subscribe, () => {
    const [route, query] = window.location.hash.slice(1).split('?');
    return route === page ? new URLSearchParams(query).get(key) : null;
  }, () => null);
}
