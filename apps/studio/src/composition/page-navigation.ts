import { createNavigationTools, resolvePageNavigation, type NavigationPorts, type NavigationTarget, type PageContext } from '@jini-ai/agentic/core';
import type { AgentNavigationScreen, PageEntityLookup, ResolvedPageEntity } from '@jini-ai/core/contracts/site/agentic';
import type { AcknowledgePageSelection, PageNavigationInput } from '@jini-ai/core/contracts/site/agentic-dom';
import type { DomPageDriverRequired } from '@jini-ai/agentic/dom';
import { z } from 'zod';
import { idSchema, type OfficeCommand, type StudioNavigationTarget, type StudioScreen } from '@open-marketing/contracts';
import type { NavigationController } from '../features/navigate/index.js';
import type { StudioApiPort, StudioRuntime } from '../shared/api/index.js';
import { NAV_GROUPS, ROUTES, isAddonTarget } from '../shared/navigation/index.js';
import { studioPageTabs } from '../shared/ui/page-tab-handles.js';
import { currentRoute, recordPath } from '../shared/ui/route-location.js';

type Host = {
  api: StudioApiPort;
  navigation: NavigationController;
  root: HTMLElement;
  runtime: Pick<StudioRuntime, 'ids' | 'clock' | 'timers'>;
  currentRun(): { runId: string; expiresAt: number; frontendSessionId?: string } | null;
  readScreen(): StudioScreen | undefined;
  visibleItems(): PageContext['visibleItems'];
};

/** Office pages keep the open record in the address, and each reads its own records by id. */
const officeRecords = {
  '/slides': { type: 'deck', read: 'deck.get' },
  '/docs': { type: 'doc', read: 'doc.get' },
  '/spreadsheets': { type: 'spreadsheet', read: 'sheet.get' },
  '/pdf': { type: 'pdf', read: 'pdf.inspect' },
  '/notes': { type: 'note', read: 'note.get' },
} as const satisfies Partial<Record<StudioNavigationTarget, { type: string; read: OfficeCommand['name'] }>>;

/** Jini marks the open deck with its editor's class, and the other pieces with the view they show. */
const openOfficeRecordSelector = '.jini-office-slides-editor, [data-piece][data-view]:not([data-view="list"], [data-piece="slides"])';
/** Jini draws this dialog only while a deck is being presented. */
const presenterSelector = '.jini-office-slide-presenter';
const presentTab = 'present';
const deckSlides = z.object({ kind: z.literal('value'), value: z.object({ slides: z.array(z.object({ id: idSchema })).min(1) }) });

/** Jini's presenter view starts from a named slide. */
async function presentationRecord({ api, id }: { api: StudioApiPort; id: string }): Promise<string> {
  const reply = await api.officeCommand?.({ name: 'deck.get', input: { id } });
  const deck = deckSlides.safeParse(reply?.ok ? reply.value : undefined);
  if (!deck.success) throw new Error('This presentation has no slide to start from');
  return id + '/present/presenter/' + deck.data.value.slides[0]!.id;
}

/** Signature placements exist only on screen until they are applied, so another file must not replace them. */
function assertNothingUnsaved(): void {
  if (/^#\/pdf\/[^/]+\/sign/u.test(currentRoute())) {
    throw new Error('A PDF is open for signing. Ask the person to finish or leave signing, then open the file.');
  }
}

function officeRecord({ page }: { page: string }) {
  return Object.hasOwn(officeRecords, page) ? officeRecords[page as keyof typeof officeRecords] : undefined;
}

function entityRoute({ page, path }: { page: StudioNavigationTarget; path: string }): { type: string; routeTemplate: string } | undefined {
  const office = officeRecord({ page });
  if (office) return { type: office.type, routeTemplate: path + '/:ref' };
  const type = page === 'campaigns' ? 'campaign' : page === 'media-library' ? 'media' : undefined;
  return type ? { type, routeTemplate: path } : undefined;
}

type SelectionEffect = NonNullable<ReturnType<Host['currentRun']>>;

function publishedScreen({ page }: { page: StudioNavigationTarget }): AgentNavigationScreen {
  const path = page.startsWith('/') ? page : '/' + page;
  const entity = entityRoute({ page, path });
  const tabs = studioPageTabs({ page });
  const entityQuery: AgentNavigationScreen['allowedQueryParams'] = entity?.type === 'campaign' ? { campaign: null } : entity?.type === 'media' ? { item: null } : {};
  return { id: page, path, label: ROUTES[page].label, description: ROUTES[page].description,
    allowedQueryParams: { ...entityQuery, ...(tabs.length ? { tab: tabs } : {}) },
    routeTemplates: entity ? [...new Set([path, entity.routeTemplate])] : [path], entityTargets: entity ? [entity] : [] };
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

async function campaignExists({ api, id }: { api: StudioApiPort; id: string }): Promise<boolean> {
  if (api.campaigns) return (await api.campaigns.get({ id })).ok;
  const snapshot = await api.snapshot({});
  if (!snapshot.ok) return false;
  const { rows } = snapshot.value;
  return [...rows.workspaces ?? [], ...rows.campaigns ?? []].some(row => row.id === id);
}

function entityLookup({ api }: { api: StudioApiPort }): PageEntityLookup {
  return async ({ page, type, id }): Promise<ResolvedPageEntity | null> => {
    if (!idSchema.safeParse(id).success) return null;
    const office = officeRecord({ page });
    if (office) return (await api.officeCommand?.({ name: office.read, input: { id } }))?.ok ? { params: { ref: id } } : null;
    if (type === 'media') return await mediaExists({ api, id }) ? { params: {}, query: { tab: 'library', item: id } } : null;
    return await campaignExists({ api, id }) ? { params: {}, query: { campaign: id } } : null;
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

/** The address changes first. The record is open once the page has finished loading its editor or viewer without an error. */
async function waitForOfficeRecord({ host, page, record, run }: { host: Host; page: StudioNavigationTarget; record: string; run: SelectionEffect }, options?: { signal?: AbortSignal }) {
  const deadline = host.runtime.clock.now({}) + 4000;
  const address = '#' + page + '/' + recordPath({ record });
  while (host.runtime.clock.now({}) < deadline) {
    // Wait first: the page still shows the previous record until it has seen the new address.
    await host.runtime.timers.wait({ delayMs: 30, signal: options?.signal });
    options?.signal?.throwIfAborted();
    liveRun(host, { run });
    if (currentRoute() !== address) break;
    const office = host.root.querySelector('.om-office[aria-busy="false"]');
    const shown = office?.querySelector(record.includes('/present/') ? presenterSelector : openOfficeRecordSelector);
    if (shown && !office!.querySelector('.jini-office-status[role="alert"]')) return 'confirmed' as const;
  }
  return 'unconfirmed' as const;
}

/** The office file the address should name, or a view inside it when presenting. */
async function requestedRecord({ api, page, input }: { api: StudioApiPort; page: StudioNavigationTarget; input: PageNavigationInput },
  options?: { present?: boolean }): Promise<string | undefined> {
  const id = officeRecord({ page }) ? input.entity?.id.trim() : undefined;
  if (id === undefined) return undefined;
  assertNothingUnsaved();
  return options?.present ? presentationRecord({ api, id }) : id;
}

/** Reuse the same Jini resolver for legacy page.navigate and published navigation.open. */
function studioDestination({ host, page, lookup }: { host: Host; page: StudioNavigationTarget; lookup: PageEntityLookup }) {
  const screen = publishedScreen({ page });
  const acknowledgeSelection = selectionReceipt(host);
  async function open(input: PageNavigationInput, options?: { signal?: AbortSignal; present?: boolean }) {
    const run = liveRun(host);
    const resolved = await resolvePageNavigation({ screen, input }, { acknowledgeSelection, lookupEntity: async args => {
      const entity = await lookup(args);
      if (!entity) throw new UnknownItem('Entity is not available on this page');
      return entity;
    } });
    const record = await requestedRecord({ api: host.api, page, input }, options);
    options?.signal?.throwIfAborted();
    liveRun(host, { run });
    const result = await host.navigation.apply({ input: { kind: 'navigate', actionId: host.runtime.ids.next({}), target: page }, query: resolved.path.split('?')[1], record });
    liveRun(host, { run });
    if (result.status !== 'completed') throw new Error(result.status === 'failed' ? result.error.message : 'Navigation did not complete');
    if (page === 'campaigns' && input.entity)
      return { ...resolved, selection: await waitForCampaignSelection({ host, entityId: input.entity.id, run }, options) };
    if (record !== undefined) return { ...resolved, selection: await waitForOfficeRecord({ host, page, record, run }, options) };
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
  // The tools accept 'slides' as well as '/slides', the slash-prefixed ID the route keeps.
  for (const id of destinations.keys()) if (id.startsWith('/')) pages[id.slice(1)] ??= pages[id];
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
  const tools = createNavigationTools({ ports });
  return { pages, tools: { ...tools, execute: ({ capabilityId, input }, options) =>
    tools.execute({ capabilityId, input: capabilityId === 'navigation.open' ? slashedPage({ input, destinations }) : input }, options) } satisfies typeof tools };
}

/** Jini compares the page with the listed IDs before OM sees it, so 'slides' becomes '/slides' here. */
function slashedPage({ input, destinations }: { input: Record<string, unknown>; destinations: ReadonlyMap<string, unknown> }): Record<string, unknown> {
  if (typeof input?.page !== 'string') return input;
  return !destinations.has(input.page) && destinations.has('/' + input.page) ? { ...input, page: '/' + input.page } : input;
}

function requestedTabs({ page, item }: NavigationTarget): readonly string[] {
  if (item !== undefined && page === 'media-library') return ['library'];
  return item !== undefined && page === '/slides' ? [presentTab] : studioPageTabs({ page });
}

async function openItem({ target, destination }: { target: NavigationTarget; destination: ReturnType<typeof studioDestination> }, options?: { signal?: AbortSignal }): Promise<Awaited<ReturnType<NavigationPorts['openPage']>>> {
  const type = destination.screen.entityTargets[0]?.type;
  // 'present' starts the presentation. It is a view of the deck, not a tab in the address.
  const present = target.page === '/slides' && target.tab === presentTab;
  const query = target.tab === undefined || present ? undefined : { tab: target.tab };
  if (target.item === undefined) {
    await destination.open({ query }, options);
    return { ok: true };
  }
  if (!type) return { ok: false, code: 'unknown_item', validIds: [] };
  try {
    const { selection } = await destination.open({ entity: { type, id: target.item }, query }, { ...options, present });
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
