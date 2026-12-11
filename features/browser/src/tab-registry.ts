import type { BrowserTab, CallContext } from "@open-marketing/contracts";
import type { TabState } from "./actions.js";
import { originOf, pageLabel } from "./rules.js";

type Context = { context: CallContext };
type Tabs = Map<string, TabState>;
type Visibility = { task?: string; allowSharedTabs: boolean };

export function createTabRegistry(_required: Record<string, never>) {
  const workspaces = new Map<string, Map<string, Tabs>>();
  const opens = new WeakMap<Tabs, { pending: number; revision: number }>();

  function backends({ context }: Context) {
    const key = JSON.stringify([context.scope.ownerId, context.scope.workspaceId]);
    const existing = workspaces.get(key);
    if (existing) return existing;
    const created = new Map<string, Tabs>();
    workspaces.set(key, created);
    return created;
  }

  function forBackend(input: Context & { backendId: string }): Tabs {
    const workspace = backends(input);
    const existing = workspace.get(input.backendId);
    if (existing) return existing;
    const created = new Map<string, TabState>();
    workspace.set(input.backendId, created);
    return created;
  }

  function state(input: Context & { task?: string; allowSharedTabs(input: { backendId: string }): boolean }) {
    return [...backends(input)].flatMap(([backendId, tabs]) => stateRows({ tabs, task: input.task,
      allowSharedTabs: input.allowSharedTabs({ backendId }) }));
  }

  function openStatus({ tabs }: { tabs: Tabs }) {
    return opens.get(tabs) ?? { pending: 0, revision: 0 };
  }

  /** Let Stop cancel every open independently without exposing a tab before it has a task. */
  async function trackOpen<T>({ tabs, work }: { tabs: Tabs; work(): Promise<T> }): Promise<T> {
    const progress = openStatus({ tabs });
    opens.set(tabs, progress);
    progress.pending += 1;
    progress.revision += 1;
    try { return await work(); } finally { progress.pending -= 1; }
  }

  return { forBackend, backends, state, openStatus, trackOpen, clear: (_input: Record<string, never>) => workspaces.clear() };
}

export function visibleTab({ tab, task, allowSharedTabs }: Visibility & { tab: TabState }): boolean {
  return task === undefined || tab.task === task || (allowSharedTabs && tab.task === undefined);
}

function stateRows({ tabs, ...visibility }: Visibility & { tabs: Tabs }) {
  return [...tabs].filter(([, tab]) => visibleTab({ tab, ...visibility }))
    .map(([tabId, { origin, controller }]) => ({ tabId, origin, controller }));
}

/** Handoff and task ownership survive navigation. Masks and dialogs only survive on the same site. */
function updatedTab({ tab, known, task }: { tab: BrowserTab; known?: TabState; task?: string }): TabState {
  const origin = originOf({ url: tab.url });
  const controller = known?.controller === "user" ? "user" : tab.controller;
  const title = pageLabel({ raw: tab.title }) || undefined;
  return known?.origin === origin ? { ...known, controller, title } : { task, origin, controller, title, sensitive: new Set() };
}

/** Remember each tab's first task without allowing another chat to adopt it via list or switch. */
export function syncTabs({ tabs, list, task, opened, unstable, allowSharedTabs }: Visibility & { tabs: Tabs; list: readonly BrowserTab[]; opened: boolean; unstable: boolean }): readonly BrowserTab[] {
  if (!unstable) removeMissing({ tabs, list });
  for (const tab of list) reconcileTab({ tabs, tab, task, opened, unstable });
  const visible = list.filter(tab => {
    const known = tabs.get(tab.tabId);
    return known ? visibleTab({ tab: known, task, allowSharedTabs }) : task === undefined;
  });
  const visibleIds = new Set(visible.map(tab => tab.tabId));
  return visible.map(({ openerTabId, ...tab }) => openerTabId && visibleIds.has(openerTabId) ? { ...tab, openerTabId } : tab);
}

function reconcileTab({ tabs, tab, task, opened, unstable }: { tabs: Tabs; tab: BrowserTab; task?: string; opened: boolean; unstable: boolean }) {
  const known = tabs.get(tab.tabId);
  const opener = tab.openerTabId === undefined ? undefined : tabs.get(tab.openerTabId);
  const newTab = opened && tab.active;
  const owner = known ? known.task : (newTab ? task ?? opener?.task : opener?.task);
  if (known || owner !== undefined || newTab || !unstable) tabs.set(tab.tabId, updatedTab({ tab, known, task: owner }));
}

function removeMissing({ tabs, list }: { tabs: Tabs; list: readonly BrowserTab[] }) {
  const listed = new Set(list.map(tab => tab.tabId));
  for (const tabId of tabs.keys()) if (!listed.has(tabId)) tabs.delete(tabId);
}
