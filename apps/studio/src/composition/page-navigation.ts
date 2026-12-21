import { routeHref } from '../shared/navigation/browser-route.js';
import { createNavigationTools, resolvePageNavigation, type NavigationPorts, type NavigationTarget, type PageContext } from '@jini-ai/agentic/core';
import type { AgentNavigationScreen, PageEntityLookup, ResolvedPageEntity } from '@jini-ai/core/contracts/site/agentic';
import type { AcknowledgePageSelection, PageNavigationInput } from '@jini-ai/core/contracts/site/agentic-dom';
import type { DomPageDriverRequired } from '@jini-ai/agentic/dom';
import { idSchema, type StudioNavigationTarget, type StudioScreen } from '@open-marketing/contracts';
import type { NavigationController } from '../features/navigate/index.js';
import type { StudioApiPort, StudioRuntime } from '../shared/api/index.js';
import { NAV_GROUPS, ROUTES, isAddonTarget } from '../shared/navigation/index.js';
import { studioPageTabs } from '../shared/ui/page-tab-handles.js';

type Host = {
  api: StudioApiPort;
  navigation: NavigationController;
  root: HTMLElement;
  runtime: Pick<StudioRuntime, 'ids' | 'clock' | 'timers'>;
  currentRun(): { runId: string; expiresAt: number; frontendSessionId?: string } | null;
  readScreen(): StudioScreen | undefined;
  visibleItems(): PageContext['visibleItems'];
};

type SelectionEffect = NonNullable<ReturnType<Host['currentRun']>>;

function publishedScreen({ page }: { page: StudioNavigationTarget }): AgentNavigationScreen {
  const path = routeHref({ route: page });
  const type = page === 'campaigns' ? 'campaign' : page === 'media-library' ? 'media' : undefined;
  const tabs = studioPageTabs({ page });
  const entityQuery: AgentNavigationScreen['allowedQueryParams'] = type === 'campaign' ? { campaign: null } : type === 'media' ? { item: null } : {};
  return { id: page, path, label: ROUTES[page].label, description: ROUTES[page].description,
    allowedQueryParams: { ...entityQuery, ...(tabs.length ? { tab: tabs } : {}) },
    routeTemplates: [path], entityTargets: type ? [{ type, routeTemplate: path }] : [] };
}

async function mediaExists({ api, id }: { api: StudioApiPort; id: string }): Promise<boolean> {
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const result = await api.media?.list({ status: 'active', cursor });
    if (!result?.ok) return false;
    if (result.value.items.some(item => item.id === id)) return true;
    cursor = result.value.cursor ?? undefined;
    if (!cursor) return false;
  }
  return false;
}

function entityLookup({ api }: { api: StudioApiPort }): PageEntityLookup {
  return async ({ type, id }): Promise<ResolvedPageEntity | null> => {
    if (!idSchema.safeParse(id).success) return null;
    if (type === 'media') return await mediaExists({ api, id }) ? { params: {}, query: { tab: 'library', item: id } } : null;
    if (api.campaigns) {
      const found = await api.campaigns.get({ id });
      return found.ok ? { params: {}, query: { campaign: id } } : null;
    }
    const snapshot = await api.snapshot({});
    if (!snapshot.ok) return null;
    const { rows } = snapshot.value;
    return [...rows.workspaces ?? [], ...rows.campaigns ?? []].some(row => row.id === id)
      ? { params: {}, query: { campaign: id } } : null;
  };
}

function liveRun(host: Host, before?: { run: SelectionEffect }): SelectionEffect {
  const run = host.currentRun();
  if (!run || run.expiresAt <= host.runtime.clock.now({}) || (before &&
    (before.run.runId !== run.runId || before.run.frontendSessionId !== run.frontendSessionId))) {
    throw new Error('No live run is bound to this page');
  }
  return run;
}

function selectionReceipt(host: Host): AcknowledgePageSelection {
  return ({ page, entityId }) => {
    const screen = host.readScreen();
    if (screen?.page !== page || screen.selection?.id !== entityId) return 'unconfirmed';
    return page !== 'media-library' || screen.selection.kind === 'lightbox' ? 'confirmed' : 'unconfirmed';
  };
}

class UnknownItem extends Error {}

/** The controller acknowledges a mounted route, not its asynchronous selection. */
async function waitForCampaignSelection({ host, entityId, run }: { host: Host; entityId: string; run: SelectionEffect }, options?: { signal?: AbortSignal }) {
  const deadline = host.runtime.clock.now({}) + 4000;
  const observe = selectionReceipt(host);
  do {
    options?.signal?.throwIfAborted();
    liveRun(host, { run });
    if (host.navigation.getSnapshot() !== 'campaigns') break;
    const row = host.root.querySelector('[data-agent-page="campaigns"] [data-selected-campaign="true"]');
    if (row?.getAttribute('data-agent-selection-id') === entityId && await observe({ page: 'campaigns', entityId }) === 'confirmed')
      return 'confirmed' as const;
    await host.runtime.timers.wait({ delayMs: 30, signal: options?.signal });
  } while (host.runtime.clock.now({}) < deadline);
  return 'unconfirmed' as const;
}

/** Reuse the same Jini resolver for legacy page.navigate and published navigation.open. */
function studioDestination({ host, page, lookup }: { host: Host; page: StudioNavigationTarget; lookup: PageEntityLookup }) {
  const screen = publishedScreen({ page });
  const acknowledgeSelection = selectionReceipt(host);
  async function open(input: PageNavigationInput, options?: { signal?: AbortSignal }) {
    const run = liveRun(host);
    const resolved = await resolvePageNavigation({ screen, input }, { acknowledgeSelection, lookupEntity: async args => {
      const entity = await lookup(args);
      if (!entity) throw new UnknownItem('Entity is not available on this page');
      return entity;
    } });
    options?.signal?.throwIfAborted();
    liveRun(host, { run });
    const result = await host.navigation.apply({ input: { kind: 'navigate', actionId: host.runtime.ids.next({}), target: page }, query: resolved.path.split('?')[1] });
    liveRun(host, { run });
    if (result.status !== 'completed') throw new Error(result.status === 'failed' ? result.error.message : 'Navigation did not complete');
    if (page === 'campaigns' && input.entity)
      return { ...resolved, selection: await waitForCampaignSelection({ host, entityId: input.entity.id, run }, options) };
    return resolved;
  }
  const dom: DomPageDriverRequired['pages'][string] = { label: screen.label, navigation: screen,
    navigate(input) {
      if (input.query) throw new Error('Use a published entity rather than passing route query parameters');
      return open(input);
    } };
  return { dom, open, screen };
}

function section({ page }: { page: StudioNavigationTarget }): string {
  return isAddonTarget({ target: page }) ? 'ADD-ONS' : NAV_GROUPS.find(group => group.targets.includes(page))?.label ?? 'HOME';
}

/** Authenticated Studio reads and route writes. Jini owns admission, schemas and receipt projection. */
export function studioPageDestinations(host: Host) {
  const lookup = entityLookup({ api: host.api });
  const destinations = new Map((Object.keys(ROUTES) as StudioNavigationTarget[]).map(page => [page, studioDestination({ host, page, lookup })]));
  const pages = Object.fromEntries([...destinations].map(([id, target]) => [id, target.dom]));
  // The tool accepts the Reports handle while the route keeps its slash-prefixed ID.
  pages.reports = pages['/reports'];
  const ports: NavigationPorts = {
    listPages() {
      liveRun(host);
      return [...destinations].map(([id, { screen }]) => ({ id, label: screen.label, description: screen.description, section: section({ page: id }) }));
    },
    readContext() {
      liveRun(host);
      const screen = host.readScreen();
      const selection = screen?.selection ?? null;
      return { route: screen?.page ?? host.navigation.getSnapshot(), tab: screen?.tab ?? null, selection,
        openRecord: screen?.page === 'campaigns' || selection?.kind === 'lightbox' || selection?.kind === 'dialog' ? selection : null,
        visibleItems: host.visibleItems() };
    },
    openPage(target, options) {
      return openPublishedPage({ target, destinations }, options);
    },
    acknowledgeSelection: selectionReceipt(host),
  };
  return { pages, tools: createNavigationTools({ ports }) };
}

function requestedTabs({ page, item }: NavigationTarget): readonly string[] {
  return page === 'media-library' && item !== undefined ? ['library'] : studioPageTabs({ page });
}

async function openItem({ target, destination }: { target: NavigationTarget; destination: ReturnType<typeof studioDestination> }, options?: { signal?: AbortSignal }): Promise<Awaited<ReturnType<NavigationPorts['openPage']>>> {
  const type = destination.screen.entityTargets[0]?.type;
  const query = target.tab === undefined ? undefined : { tab: target.tab };
  if (target.item === undefined) {
    await destination.open({ query }, options);
    return { ok: true };
  }
  if (!type) return { ok: false, code: 'unknown_item', validIds: [] };
  try {
    const { selection } = await destination.open({ entity: { type, id: target.item }, query }, options);
    return { ok: true, selection };
  } catch (error) {
    if (error instanceof UnknownItem) return { ok: false, code: 'unknown_item', validIds: [] };
    throw error;
  }
}

async function openPublishedPage({ target, destinations }: { target: NavigationTarget;
  destinations: ReadonlyMap<StudioNavigationTarget, ReturnType<typeof studioDestination>>;
}, options?: { signal?: AbortSignal }): Promise<Awaited<ReturnType<NavigationPorts['openPage']>>> {
  const destination = destinations.get(target.page as StudioNavigationTarget);
  if (!destination) return { ok: false, code: 'unknown_page', validIds: [...destinations.keys()] };
  const tabs = requestedTabs(target);
  if (target.tab !== undefined && !tabs.includes(target.tab)) return { ok: false, code: 'invalid_tab', validIds: tabs };
  return openItem({ target, destination }, options);
}
