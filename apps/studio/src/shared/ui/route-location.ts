import { studioNavigationTargetSchema } from '@open-marketing/contracts';

type ReadHost = Pick<Window, 'location'>;
type RouteHost = Pick<Window, 'location' | 'history' | 'dispatchEvent' | 'document'>;
type EventHost = RouteHost & Pick<Window, 'addEventListener' | 'removeEventListener'>;

function hostWindow(): EventHost { return window; }

function routePath(required: { path: string }): string | null {
  const bare = required.path.replace(/^\//u, '');
  if (/^(?:(?:docs|spreadsheets)\/[^/]+|pdf\/[^/]+(?:\/sign)?)$/u.test(bare)) return '/' + bare;
  if (studioNavigationTargetSchema.safeParse('/' + bare).success) return '/' + bare;
  return studioNavigationTargetSchema.safeParse(bare).success ? bare : null;
}

/** Observability was a Settings section; saved links to it open its page. */
function movedRoute({ route }: { route: string }): string {
  return /^#?\/?settings\?(?:[^#]*&)?tab=observability(?:&|$)/u.test(route) ? '#observability' : route;
}

/** Addresses that open another page: Observability was called Diagnostics for a while, and Forms sits under Settings. */
const movedPaths: Readonly<Record<string, string>> = { '/diagnostics': '#observability', '/forms': '#/settings/forms' };

/** The route of an address to rewrite: an old #route fragment, or a path that now opens another page. */
function staleRoute({ location }: ReadHost): string | null {
  const { hash, pathname, search } = location;
  if (hash.length > 1) return hash;
  const moved = movedPaths[pathname];
  return moved === undefined ? null : moved + search;
}

/** The page route in hash form ('#campaigns?tab=x', '#/ai-agents'), read from the clean URL path.
 * A fragment still in the URL (an old bookmark, a test) wins, so older links keep opening their page.
 * @complexity O(1) per read against the fixed route list.
 */
export function currentRoute(optional: { host?: ReadHost } = {}): string {
  const { hash, pathname, search } = (optional.host ?? hostWindow()).location;
  if (hash.length > 1) return movedRoute({ route: hash });
  if (pathname === '/' || pathname === '') return '';
  const moved = movedPaths[pathname];
  if (moved !== undefined) return moved + search;
  return movedRoute({ route: '#' + (routePath({ path: pathname }) ?? pathname.slice(1)) + search });
}

/** The URL ('/campaigns?tab=x') for a route in hash form, or null for an in-page anchor such as #main. */
export function routeUrl(required: { route: string }): string | null {
  const [path = '', query] = movedRoute(required).replace(/^#/u, '').split('?');
  if (!path) return '/' + (query ? '?' + query : '');
  if (routePath({ path }) === null) return null;
  return '/' + path.replace(/^\//u, '') + (query ? '?' + query : '');
}

/** The path of a saved record below its page. A record may name a view inside it, as in <deck>/present/presenter/<slide>. */
export function recordPath(required: { record: string }): string {
  return required.record.split('/').map(encodeURIComponent).join('/');
}

/** Jini's Slides page reads the open deck from the fragment, so a deck's URL is '/slides#/slides/<deck>'. */
function deckUrl(required: { route: string }): string | null {
  const path = /^#?(\/slides\/[^?]+)/u.exec(required.route)?.[1];
  return path === undefined ? null : '/slides#' + path;
}

/** Fired when a route rewrites the current entry in place, so Back/Forward keep their trail. */
export const routeReplacedEvent = 'om-route-replaced';

/** A push creates a new entry even when its address matches a previous visit. */
export const routePushedEvent = 'om-route-pushed';

export function routePosition({ history }: Pick<Window, 'history'>): number {
  const position: unknown = history.state?.omRoutePosition;
  return typeof position === 'number' && Number.isSafeInteger(position) ? position : 0;
}

function announce(required: { host: RouteHost; type?: string }): void {
  // pushState fires no event; page tabs, selections and Back/Forward still listen for hashchange.
  const change = required.host.document.createEvent('Event');
  change.initEvent(required.type ?? 'hashchange', false, false);
  required.host.dispatchEvent(change);
}

/** Open a route given in hash form with a clean path URL. Replace rewrites the entry quietly, like replaceState. */
export function goToRoute(required: { route: string }, optional: { replace?: boolean; host?: RouteHost } = {}): void {
  const host = optional.host ?? hostWindow();
  const url = deckUrl(required) ?? routeUrl(required) ?? '/' + required.route.replace(/^[#/]+/u, '');
  const { pathname, search, hash } = host.location;
  if (url === pathname + search + hash) return;
  if (optional.replace) { host.history.replaceState(host.history.state, '', url); announce({ host, type: routeReplacedEvent }); return; }
  host.history.pushState({ ...host.history.state, omRoutePosition: routePosition(host) + 1 }, '', url);
  announce({ host, type: routePushedEvent });
  announce({ host });
}

/** Studio links keep their #route hrefs; a plain click opens the clean path instead. Back/Forward re-announce the route. */
export function installCleanRoutes(optional: { host?: EventHost } = {}): () => void {
  const host = optional.host ?? hostWindow();
  // Old #route links (bookmarks, the desktop menu, scripts) and former paths land on the clean path before any reader runs.
  const cleanHash = (): void => {
    const stale = staleRoute(host);
    const url = stale === null ? null : routeUrl({ route: stale });
    if (url !== null) host.history.replaceState(host.history.state, '', url);
  };
  cleanHash();
  const click = (event: MouseEvent): void => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
    const href = link?.getAttribute('href');
    if (!href || link?.getAttribute('target') === '_blank' || routeUrl({ route: href }) === null) return;
    event.preventDefault();
    goToRoute({ route: href }, { host });
  };
  const popped = (): void => announce({ host });
  host.document.addEventListener('click', click);
  host.addEventListener('popstate', popped);
  host.addEventListener('hashchange', cleanHash, true);
  return () => {
    host.document.removeEventListener('click', click);
    host.removeEventListener('popstate', popped);
    host.removeEventListener('hashchange', cleanHash, true);
  };
}
