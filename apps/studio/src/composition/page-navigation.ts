import { resolvePageNavigation } from '@jini-ai/agentic/core';
import type { AgentNavigationScreen, PageEntityLookup, ResolvedPageEntity } from '@jini-ai/core/contracts/site/agentic';
import { idSchema, type StudioNavigationTarget } from '@open-marketing/contracts';
import type { DomPageDriverRequired } from '@jini-ai/agentic/dom';
import type { NavigationController } from '../features/navigate/index.js';
import type { StudioApiPort, StudioRuntime } from '../shared/api/index.js';
import { ROUTES } from '../shared/navigation/index.js';

function publishedScreen({ page }: { page: StudioNavigationTarget }): AgentNavigationScreen {
  const path = page.startsWith('/') ? page : '/' + page;
  const campaign = page === 'campaigns';
  const media = page === 'media-library';
  const allowedQueryParams: AgentNavigationScreen['allowedQueryParams'] = campaign ? { campaign: null } :
    media ? { tab: ['library'], item: null } : {};
  return { id: page, path, label: ROUTES[page].label, description: ROUTES[page].description, allowedQueryParams,
    routeTemplates: [path], entityTargets: campaign || media ? [{ type: campaign ? 'campaign' : 'media', routeTemplate: path }] : [] };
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
    const snapshot = await api.snapshot({});
    if (!snapshot.ok) return null;
    const { rows } = snapshot.value;
    return [...rows.workspaces ?? [], ...rows.campaigns ?? []].some(row => row.id === id)
      ? { params: {}, query: { campaign: id } } : null;
  };
}

/** Jini validates destinations, OM binds its existing hash routes and rendered-page receipt.
 * The deep link requests selection. It is not Jini's acknowledgement of a rendered item. */
export function studioPageDestinations({ api, navigation, runtime, currentRun }: {
  api: StudioApiPort; navigation: NavigationController; runtime: Pick<StudioRuntime, 'ids' | 'clock'>; currentRun(): { runId: string; expiresAt: number } | null;
}): DomPageDriverRequired['pages'] {
  const lookupEntity = entityLookup({ api });
  return Object.fromEntries((Object.keys(ROUTES) as StudioNavigationTarget[]).map(page => {
    const screen = publishedScreen({ page });
    const destination: DomPageDriverRequired['pages'][string] = { label: screen.label, navigation: screen,
      async navigate(input) {
        const run = currentRun();
        if (input.query) throw new Error('Use a published entity rather than passing route query parameters');
        const resolved = await resolvePageNavigation({ screen, input }, { lookupEntity });
        if (!run || currentRun()?.runId !== run.runId || run.expiresAt <= runtime.clock.now({})) throw new Error('No live run is bound to this page');
        const query = resolved.path.split('?')[1];
        const result = await navigation.apply({ input: { kind: 'navigate', actionId: runtime.ids.next({}), target: page }, query });
        if (result.status !== 'completed') throw new Error(result.status === 'failed' ? result.error.message : 'Navigation did not complete');
        return resolved;
      } };
    return [page, destination];
  }));
}
