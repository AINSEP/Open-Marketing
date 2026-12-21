import { createAdminShellNavigation } from '@jini-ai/admin/browser/shell-navigation';
import { adminHref } from '@jini-ai/admin/core';
import { studioNavigationTargetSchema } from '@open-marketing/contracts';

type Host = Pick<Window, 'location' | 'history' | 'document' | 'dispatchEvent' | 'addEventListener' | 'removeEventListener'>;
const base = '';

export function routeHref({ route }: { route: string }): string {
  return adminHref({ routePath: route }, { base });
}

export function routeTarget({ pathname }: { pathname: string }) {
  const route = pathname.replace(/\/$/, '');
  const bare = studioNavigationTargetSchema.safeParse(route.slice(1));
  return bare.success ? bare : studioNavigationTargetSchema.safeParse(route || 'workspaces');
}

export function studioBrowserNavigation({ host }: { host: Host }) {
  const adapter = createAdminShellNavigation({ window: host, location: host.location, document: host.document });
  return {
    navigate({ route }: { route: string }, options?: { replace?: boolean }) {
      if (options?.replace) {
        host.history.replaceState(host.history.state, '', routeHref({ route }));
        host.dispatchEvent(new PopStateEvent('popstate', { state: host.history.state }));
        return;
      }
      adapter.navigate({ base, routePath: route });
    },
    listen({ listener }: { listener: () => void }) {
      return adapter.subscribe({ base, onChange: listener });
    },
    installLinks() { return adapter.installLinkInterceptor({ base }); },
  };
}

/** Older Studio bookmarks used both #/chat and #campaigns. Migrate on the old root URL. */
export function migrateStudioBookmark({ host }: { host: Host }): void {
  const { pathname, hash } = host.location;
  if (pathname !== '/' || !hash || host.document.getElementById(hash.slice(1))) return;
  const destination = routeHref({ route: hash.slice(1) });
  if (destination.startsWith('//') || !routeTarget({ pathname: destination.split(/[?#]/, 1)[0]! }).success) return;
  host.history.replaceState(host.history.state, '', destination);
}
