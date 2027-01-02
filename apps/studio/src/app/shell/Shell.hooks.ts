import type { ChatPaneAgentSelection } from '@jini-ai/chat/react/chat-pane';
import type { KitErrorBoundary } from '@jini-ai/ui';
import type { PendingParts } from './pending-parts.hooks.js';
import { pickerSelection, runtimeInventory, useStudioRuntimeInventory } from '../../widgets/om-chat/index.js';
import { useInstalledAddons } from '../../shared/api/installed-addons.hooks.js';
import type { WorkspaceLanguageProps } from '../../pages/sections/index.js';
import { useHistoryNav } from "./history-nav.hooks.js";
import { timeoutReason } from "../../shared/api/index.js";
import { useAppearance, usePortSnapshot } from "../../shared/ui/index.js";
import type { AppearanceHost } from "../../shared/ui/index.js";
import { useT } from "@jini-ai/ui";
import { publishAssistantDockState, subscribeToAssistantDockRequests } from "@jini-ai/admin/shell/lib/assistant-dock-bus";
import { useNativeDialog } from "@jini-ai/ui-kit/react/native";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComponentProps, Dispatch, MouseEvent, SetStateAction } from "react";
import type { NavigationTarget, StudioNavigationTarget, AddonNavigationTarget, MarketplaceNavigationTarget, PlannedNavigationTarget, StudioContribution } from "@open-marketing/contracts";
import type { ChatSession, ChatState } from "../../features/chat-run/index.js";
import type { NavigationController } from "../../features/navigate/index.js";
import { parseStudioSnapshot } from "../../shared/api/index.js";
import { rememberChatHistory, restoreChatHistory } from './chat-history.js';
import type { StudioApiPort, StudioSnapshot } from "../../shared/api/index.js";
import type { StudioRuntime } from "../../shared/api/index.js";
import type { StudioChartHost } from '../../features/chart-providers/index.js';
import { NAV_GROUPS, NAV_TOP, ROUTES, SOON_TARGETS, isAddonTarget, isCanvasTarget, isMarketplaceTarget, isPlannedTarget, navigationGroups } from "../../shared/navigation/index.js";
import { reportScreenCrash } from './screen-crash.js';
import { useSidebarEmptyClickToggle } from "./sidebar-blank-click.hooks.js";
import { stopBrowser } from '../../pages/browser/index.js';
import { emptyOperationReview } from '../../shared/api/tool-operation.js';
import { useHashSelection } from '../../shared/ui/hash-selection.hooks.js';
import { useProjectionRevision } from '../../shared/api/projections.js';

import type { WatchMode } from "../../features/chat-run/index.js";
import type { ConnectorUiPorts } from '@jini-ai/connectors/react';
import type { StudioCalendarHost } from "../../pages/calendar/index.js";
import type { StudioSchedulerHost } from "../../pages/automations/index.js";
import type { StudioOfficeHost } from "../../pages/office/index.js";
import { goToRoute } from '../../shared/ui/route-location.js';
import { useDockOpen } from './dock-open.hooks.js';
export interface ShellProps { readonly watch?: WatchMode; readonly api: StudioApiPort; readonly runtime: StudioRuntime; readonly navigation: NavigationController; readonly session: ChatSession; readonly appearance?: AppearanceHost; readonly chatDisplay?: import('../../shared/ui/chat-display.js').ChatDisplay; readonly doc?: Document; readonly language?: WorkspaceLanguageProps; readonly charts?: { host: StudioChartHost; revision: number }; readonly calendar?: StudioCalendarHost; readonly connectorSignIn?: string; readonly connectorPorts?: Pick<ConnectorUiPorts, 'catalog' | 'installer'>; readonly scheduler?: StudioSchedulerHost; readonly office?: StudioOfficeHost; readonly online?: boolean; readonly reconnectVersion?: number; readonly quietReconnectVersion?: number; readonly addonRevision?: number }
export interface NavLink { readonly target: StudioNavigationTarget; readonly label: string; readonly name: string; readonly icon: string; readonly active: boolean; readonly soon?: string; readonly title?: string; readonly onClick?: (event: MouseEvent<HTMLAnchorElement>) => void }
export interface NavGroup { readonly label: string; readonly id: string; readonly links: readonly NavLink[]; readonly open: boolean; readonly toggle: () => void }
const emptyReview = { getSnapshot: () => emptyOperationReview, subscribe: () => () => undefined };

/** The shared review stays above open editors and keeps emergency Stop available. */
export function useOperationReview(required: Pick<ShellProps, 'api' | 'runtime' | 'doc'>) {
  const { card, unconfirmedId } = usePortSnapshot(required.api.toolOperations ?? emptyReview);
  const dialog = useNativeDialog({ open: card !== null, title: '', className: 'operation-review',
    onClose() { /* Only the server-owned card can dismiss the review. */ } }, { document: required.doc });
  const [stopping, setStopping] = useState(false);
  async function stop() {
    setStopping(true);
    try { if (await stopBrowser(required)) return; }
    catch { /* Stop can be tried again. */ }
    setStopping(false);
  }
  useEffect(() => setStopping(false), [card?.cardId]);
  useLayoutEffect(() => {
    if (card?.cardId) dialog.props.ref.current?.querySelector<HTMLButtonElement>('button[data-choice="cancel"]')?.focus();
  }, [card?.cardId, dialog.props.ref]);
  return { card, dialog, unconfirmedId, browser: card?.arguments.tool === 'om_browser_settings', stopping, stop };
}
/** Legacy Integrations and Plugins links resolve to their Add-ons pages. */
const addonDestinations: Partial<Record<StudioNavigationTarget, StudioNavigationTarget>> = {
  "/addons/integrations": "/addons/agent-plugins", plugins: "/addons/plugins",
};
function addonDestination({ target }: { target: StudioNavigationTarget }): StudioNavigationTarget {
  return addonDestinations[target] ?? target;
}
/** Model runtimes are keyed on AI Agents, so their add-on rows link there. */
export function modelProviderIds({ settings }: ChatState) {
  return settings?.runtimes?.filter(item => item.mode !== 'cli').map(item => item.id);
}

/** App owns shared routing and boot data; widgets receive only downward ports and state. */
export function useShell(required: ShellProps) {
  const t = useT();
  const appearance = useAppearance(required.appearance ?? { root: null, storage: null });
  const originalTarget = usePortSnapshot(required.navigation);
  const target = addonDestination({ target: originalTarget });
  useEffect(() => {
    if (originalTarget !== target && required.doc?.defaultView) goToRoute({ route: target }, { host: required.doc.defaultView });
  }, [originalTarget, target, required.doc]);
  const history = useHistoryNav({ host: required.doc?.defaultView, doc: required.doc });
  const session: ChatState = usePortSnapshot(required.session);
  const workspaceOperationId = session.tools.findLast(({ name, status }) => status === 'completed' && name === 'om_allowance_set')?.operationId;
  const handoffOperationId = session.tools.findLast(({ name, status }) => status === 'completed' && name === 'om_browser_handoff')?.operationId;
  const [snapshotRevision, setSnapshotRevision] = useState(0);
  const refreshSnapshot = (): void => setSnapshotRevision(value => value + 1);
  const overviewRevision = useOverviewCampaignRevision({ api: required.api, target });
  const { snapshot, error, retry, retrying } = useWorkspaceSnapshot({ ...required, workspaceOperationId, snapshotRevision: snapshotRevision + overviewRevision });
  const chatRoute = useChatRoute({ target, navigation: required.navigation });
  const { chatOpen, setChatOpen } = chatRoute;
  const assistant = useWorkspaceAssistant({ ...required, snapshot });
  useEffect(() => subscribeToAssistantDockRequests({ listener: setChatOpen }), []);
  useEffect(() => { publishAssistantDockState({ open: chatOpen }); }, [chatOpen]);
  const chatEntry = useChatEntry({ setChatOpen, available: snapshot !== null });
  const contributions = snapshot?.contributions ?? [];
  const allowanceTab = contributions.some(entry => entry.kind === 'settings' && entry.id === 'allowance');
  const settingsReady = snapshot !== null || error !== '';
  const sidebar = useSidebar({ ...required, target, chatOpen, contributions, settingsReady, focusChat: chatRoute.focusChat });
  const pageFocus = useShellPageFocus({ originalTarget, navigation: required.navigation });
  const toggleChat = (): void => setChatOpen(value => !value);
  const openChat = (): void => setChatOpen(true);
  const route = { target };
  const addonTarget: AddonNavigationTarget | null = isAddonTarget(route) ? route.target : null;
  const marketplaceTarget: MarketplaceNavigationTarget | null = isMarketplaceTarget(route) ? route.target : null;
  const connectorTarget = target === "/connect" || target === "connections";
  const plannedTarget: PlannedNavigationTarget | null = !connectorTarget && isPlannedTarget(route) ? route.target : null;
  const canvasTarget: NavigationTarget | null = isCanvasTarget(route) ? route.target : null;
  const page = ROUTES[target];
  useTabTitle({ doc: required.doc, page: t(page.label) });
  const reportCrash: ComponentProps<typeof KitErrorBoundary>['onError'] = error => reportScreenCrash({ track: required.runtime.track, screen: required.navigation.getSnapshot, error });
  const connection = connectionLabels({ snapshot, error, online: required.online });
  return { history, target, requestedTarget: originalTarget, addonTarget, marketplaceTarget, plannedTarget, connectorTarget, canvasTarget, snapshot, session, handoffOperationId, error: t(error), chatOpen, toggleChat, openChat, ...chatEntry, ...pageFocus, sidebar, appearance, page: { ...page, label: t(page.label), description: t(page.description) }, connection: { ...connection, badge: t(connection.badge), sidebar: t(connection.sidebar) }, ...assistant, chatRoute,
    server: snapshot?.metrics.find(metric => metric.label === 'Server'), refreshSnapshot, retry, retrying, allowanceTab, settingsReady,
    reportCrash };

}

/** Browser tabs, history entries and the desktop window name the page that is open. */
function useTabTitle({ doc, page }: { doc: Document | undefined; page: string }): void {
  useEffect(() => { if (doc) doc.title = `${page} · Open Marketing`; }, [doc, page]);
}

/** The settings shortcut owns return focus when its page is left. */
function useShellPageFocus({ originalTarget, navigation }: { originalTarget: StudioNavigationTarget; navigation: NavigationController }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const settingsRef = useRef<HTMLButtonElement>(null);
  const returnToSettings = useRef(false);
  const openSettings = (): void => {
    if (navigation.getSnapshot() === 'settings') return;
    returnToSettings.current = true;
    navigation.select({ target: 'settings' });
  };
  useEffect(() => {
    const canvas = headingRef.current?.closest('main');
    if (canvas) canvas.scrollTop = 0;
    if (originalTarget !== 'settings' && returnToSettings.current) {
      returnToSettings.current = false;
      settingsRef.current?.focus();
    } else headingRef.current?.focus({ preventScroll: true });
  }, [originalTarget]);
  return { headingRef, settingsRef, openSettings };
}

/** Acknowledges the route once its page is mounted, and again when the same route is opened while it stays up. */
export function useRouteMounted({ target, navigation, parts }: { target: StudioNavigationTarget; navigation: NavigationController; parts: PendingParts }): void {
  useEffect(() => {
    const report = () => { if (!parts.size()) navigation.rendered({ target }); };
    report();
    const stopParts = parts.subscribe({ listener: report });
    const stopRoutes = navigation.subscribe({ listener: () => {
      if (navigation.getSnapshot() === target) report();
    } });
    return () => { stopParts(); stopRoutes(); };
  }, [target, navigation, parts]);
}

/** Every consumer reads the same session and catalog revision for this workspace. */
function useWorkspaceAssistant({ api, runtime, session, online, addonRevision, reconnectVersion, snapshot }: ShellProps & { snapshot: StudioSnapshot | null }) {
  const chatAvailable = online !== false && snapshot !== null && snapshot.mode !== 'unavailable';
  const mode = snapshot?.mode ?? 'unavailable';
  const revision = addonRevision ?? reconnectVersion;
  const inventory = useStudioRuntimeInventory({ session, enabled: chatAvailable && mode !== 'sample', revision });
  const installedAddons = useInstalledAddons({ api, runtime, addonRevision: revision, enabled: chatAvailable && Boolean(api.addons) });
  return { chatAvailable, mode, inventory, installedAddons };
}

/** Route changes request focus independently of dock toggles and preserve the mounted draft. */
function useChatRoute({ target, navigation }: { target: StudioNavigationTarget; navigation: NavigationController }) {
  const fullPageChat = target === '/chat';
  const [dockOpen, setChatOpen] = useDockOpen();
  const [focusRequest, requestFocus] = useState(0);
  const [sampleSelection, setSampleSelection] = useState(() => pickerSelection({ settings: null, runtimes: runtimeInventory({ sample: true, settings: null }) }));
  const focusChat = useCallback(() => { requestFocus(current => current + 1); }, []);
  // Entering /chat leaves the dock open behind it. No other page opens a closed assistant: the person closed it,
  // and Playground has its own button for it. Adjusted during render, so there is no extra effect pass.
  const [wasFullPageChat, setWasFullPageChat] = useState(false);
  if (wasFullPageChat !== fullPageChat) {
    setWasFullPageChat(fullPageChat);
    if (fullPageChat) setChatOpen(true);
  }
  useEffect(() => {
    if (fullPageChat) focusChat();
  }, [fullPageChat, focusChat]);
  const openChat = ({ sampleSelection }: { sampleSelection?: ChatPaneAgentSelection }): void => {
    if (sampleSelection) setSampleSelection(sampleSelection);
    navigation.select({ target: '/chat' });
  };
  return { chatOpen: !fullPageChat && dockOpen, fullPageChat, setChatOpen, focusRequest, focusChat, sampleSelection, setSampleSelection, openChat,
    isCurrent: () => navigation.getSnapshot() === '/ai-agents' };
}

/** Only Overview uses the boot projection's recent-campaign summary. */
function useOverviewCampaignRevision({ api, target }: { api: StudioApiPort; target: StudioNavigationTarget }) {
  const revision = useProjectionRevision({ revisions: api.projections, projection: 'campaigns' });
  const [overviewRevision, setOverviewRevision] = useState(revision);
  useEffect(() => { if (target === 'workspaces') setOverviewRevision(revision); }, [revision, target]);
  return overviewRevision;
}

function useChatEntry({ available, setChatOpen }: { available: boolean; setChatOpen: Dispatch<SetStateAction<boolean>> }) {
  const [prefill, setPrefill] = useState<{ text: string }>();
  const [setupRequest, setSetupRequest] = useState(0);
  const setup = useHashSelection({ page: 'workspaces', key: 'setup' });
  useEffect(() => {
    if (!available || setup !== 'ai') return;
    goToRoute({ route: '#workspaces' }, { replace: true });
    setChatOpen(true);
    setSetupRequest(value => value + 1);
  }, [available, setup, setChatOpen]);
  function openPrompt(input: { text: string }) {
    setPrefill(input);
    setChatOpen(true);
  }
  function focusAssistant(): void { openPrompt({ text: '' }); }
  return { openPrompt, focusAssistant, prefill, setupRequest };
}

/** Refresh the boot data while keeping the open conversation intact. */
function useWorkspaceSnapshot(required: Pick<ShellProps, "api" | "runtime" | "session" | "reconnectVersion" | "appearance"> & { workspaceOperationId?: string; snapshotRevision: number }) {
  const { api, runtime, session, reconnectVersion, workspaceOperationId, snapshotRevision } = required;
  const [snapshot, setSnapshot] = useState<StudioSnapshot | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const retry = useCallback((): void => { setRetrying(true); setAttempt(value => value + 1); }, []);
  const storage = required.appearance?.storage;
  const hydrated = useRef<{ session: ChatSession; pending?: Promise<void> } | null>(null);
  const workspace = snapshot?.mode === 'connected' ? snapshot.workspace : undefined;
  useEffect(() => workspace ? rememberChatHistory({ session, storage, workspace }) : undefined, [session, storage, workspace]);
  useEffect(() => {
    const controller = runtime.abort();
    const deadline = runtime.timers.schedule({ delayMs: 10000, callback: () => { controller.abort(timeoutReason()); setRetrying(false); setError("Workspace request timed out."); } });
    const load = async (): Promise<void> => {
      const result = await api.snapshot({ signal: controller.signal });
      runtime.timers.cancel({ handle: deadline });
      if (controller.signal.aborted) return;
      if (!result.ok) { setError("Could not load the workspace."); return; }
      const parsed = parseStudioSnapshot({ input: result.value });
      if (!parsed.ok) { setError("Workspace data could not be safely displayed."); return; }
      if (hydrated.current?.session !== session) {
        session.hydrate({ input: parsed.value });
        hydrated.current = { session, pending: parsed.value.mode === 'sample' ? undefined : restoreChatHistory({ session, storage, workspace: parsed.value.workspace }) };
      }
      await hydrated.current?.pending;
      if (!controller.signal.aborted) { setError(""); setSnapshot(parsed.value); }
    };
    void load().catch(() => {
      if (controller.signal.aborted) return;
      runtime.timers.cancel({ handle: deadline });
      setError("Could not load the workspace.");
    }).finally(() => { if (!controller.signal.aborted) setRetrying(false); });
    return () => { controller.abort(); runtime.timers.cancel({ handle: deadline }); };
  }, [api, runtime, session, reconnectVersion, storage, workspaceOperationId, snapshotRevision, attempt]);
  return { snapshot, error, retry, retrying };
}

/** Rail preference is device-local, best effort; a malformed value means expanded. */
function readRail(required: { storage: AppearanceHost["storage"] }): boolean {
  try { return required.storage?.getItem("om.sidebar-rail.v1") === "true"; }
  catch { /* Blocked storage leaves the rail expanded. */ return false; }
}

const sidebarGroupsKey = "om.sidebar-groups.v1";

/** Keep the group of a new destination visible, even on a direct visit. */
function readClosedGroups({ storage, target }: { storage: AppearanceHost["storage"]; target: StudioNavigationTarget }): readonly string[] {
  try {
    const [previous, ...closed] = storage?.getItem(sidebarGroupsKey)?.split("\n") ?? [];
    return NAV_GROUPS.filter(group => closed.includes(group.label) && (previous === target || !group.targets.includes(target)))
      .map(group => group.label);
  } catch { /* Blocked storage leaves all navigation links available. */ return []; }
}

/** A long menu on a short window leaves the current page's entry below the fold; bring it into view. */
function useActiveNavInView({ doc, target, rail }: { doc: Document | undefined; target: StudioNavigationTarget; rail: boolean }): void {
  useEffect(() => {
    doc?.querySelector('#studio-sidebar .nav-link[aria-current="page"]')?.scrollIntoView?.({ block: "nearest" });
  }, [doc, target, rail]);
}

/** Small OM-owned navigation model. React callbacks live here, never inside TSX bodies.
 * Snapshot contributions choose visible add-on links; all destinations remain host-owned.
 */
function useSidebar(required: ShellProps & { target: StudioNavigationTarget; chatOpen: boolean; contributions: readonly StudioContribution[]; settingsReady: boolean; focusChat(): void }) {
  const t = useT();
  const storage = required.appearance?.storage ?? null;
  const [rail, setRail] = useState(() => readRail({ storage }));
  const compact = useCompactDock(required);
  const narrow = useNarrowWindow(required);
  const forced = (required.chatOpen && compact) || narrow;
  const [override, setOverride] = useState<boolean | null>(null);
  useEffect(() => { setOverride(null); }, [forced]);
  const effectiveRail = override ?? (rail || forced);
  const [closed, setClosed] = useState(() => readClosedGroups({ storage, target: required.target }));
  const previousTarget = useRef(required.target);
  // A page opened by its address or by the assistant is shown in an open group.
  useEffect(() => {
    if (previousTarget.current === required.target) return;
    previousTarget.current = required.target;
    const home = NAV_GROUPS.find(group => group.targets.includes(required.target));
    if (home) setClosed(value => value.filter(label => label !== home.label));
  }, [required.target]);
  useEffect(() => {
    try { storage?.setItem(sidebarGroupsKey, [required.target, ...closed].join("\n")); }
    catch { /* Groups remain usable when storage is blocked. */ }
  }, [storage, required.target, closed]);
  const toggleRail = useCallback((): void => {
    if (forced) setOverride(value => !(value ?? true));
    else setRail(value => !value);
  }, [forced]);
  useEffect(() => {
    try { storage?.setItem("om.sidebar-rail.v1", String(rail)); }
    catch { /* Restricted storage does not disable the visible toggle. */ }
  }, [storage, rail]);
  useSidebarEmptyClickToggle({ doc: required.doc, matchMedia: required.appearance?.matchMedia, navId: "studio-sidebar", toggleRail });
  useActiveNavInView({ doc: required.doc, target: required.target, rail: effectiveRail });
  const link = ({ route }: { route: StudioNavigationTarget }): NavLink => {
    const label = t(ROUTES[route].label);
    const soon = SOON_TARGETS.has(route) ? t("Soon") : undefined;
    // A collapsed icon shows no words, so its name and tooltip have to say Soon.
    const name = effectiveRail && soon ? `${label} (${soon})` : label;
    return {
      target: route, icon: ROUTES[route].icon, label, name, soon, active: route === required.target || (route === "/connect" && required.target === "connections"),
      title: effectiveRail ? name : undefined,
      onClick: navigationClick({ target: route, navigation: required.navigation, onCurrent: route === '/chat' ? required.focusChat : undefined }),
    };
  };
  const navigation = navigationGroups({ contributions: required.contributions });
  // Publish the sidebar Settings link with its final layout. Add-on rows above it
  // can otherwise move it mid-click. The top-bar Settings link stays available.
  const groups: readonly NavGroup[] = navigation.map(group => ({
    label: t(group.label), id: "nav-" + group.label.toLowerCase(), open: !closed.includes(group.label),
    toggle: () => setClosed(value => value.includes(group.label) ? value.filter(label => label !== group.label) : [...value, group.label]),
    links: group.targets.filter(route => isListed({ route, settingsReady: required.settingsReady, timings: Boolean(required.api.observability) })).map(route => link({ route })),
  }));
  return { rail: effectiveRail, toggleRail, primary: NAV_TOP.map(route => link({ route })), groups,
    toggleLabel: effectiveRail ? t("Expand sidebar") : t("Collapse sidebar") };
}

/** Settings waits for its data; Observability exists only where timings can be read. */
function isListed({ route, settingsReady, timings }: { route: StudioNavigationTarget; settingsReady: boolean; timings: boolean }): boolean {
  if (route === 'settings') return settingsReady;
  return route !== 'observability' || timings;
}

/** Modified clicks keep the browser's copy and open-link behavior. */
function navigationClick({ target, navigation, onCurrent }: { target: StudioNavigationTarget; navigation: NavigationController; onCurrent?: () => void }): NavLink["onClick"] {
  return event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (target === navigation.getSnapshot()) onCurrent?.();
    navigation.select({ target });
  };
}

/** Snapshot access is the only connection claim; it does not assert agent/vendor readiness. */
function connectionLabels(required: { snapshot: StudioSnapshot | null; error: string; online?: boolean }) {
  if (required.online === false) return { state: "loading", badge: "Reconnecting", sidebar: "Reconnecting to server" };
  if (required.error) return { state: "unavailable", badge: "Unavailable", sidebar: "Server unavailable" };
  if (!required.snapshot) return { state: "loading", badge: "Connecting", sidebar: "Connecting to server" };
  const labels = {
    connected: { state: "connected", badge: "Connected", sidebar: "Server connected" },
    sample: { state: "sample", badge: "Sample data", sidebar: "Local sandbox · preview" },
    unavailable: { state: "unavailable", badge: "Unavailable", sidebar: "Server unavailable" },
  };
  return labels[required.snapshot.mode];
}

/** Narrow windows start with the collapsed rail; the toggle still expands it without saving that choice. */
function useNarrowWindow(required: ShellProps): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = required.appearance?.matchMedia?.('(max-width: 900px)');
    if (!query) return;
    const sync = (): void => { setNarrow(query.matches); };
    sync(); query.addEventListener?.('change', sync);
    return () => query.removeEventListener?.('change', sync);
  }, [required.appearance?.matchMedia]);
  return narrow;
}

/** Temporarily free page width for a docked assistant without overwriting the saved rail choice. */
function useCompactDock(required: ShellProps): boolean {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const query = required.appearance?.matchMedia?.('(min-width: 901px) and (max-width: 1171.98px)');
    if (!query) return;
    const sync = (): void => { setCompact(query.matches); };
    sync(); query.addEventListener?.('change', sync);
    return () => query.removeEventListener?.('change', sync);
  }, [required.appearance?.matchMedia]);
  return compact;
}

/** An alert's link selects the conversation it came from and opens the chat. */
export function alertChatOpener({ session, focus }: { session: ShellProps['session']; focus(): void }) {
  return ({ conversationId }: { conversationId: string }) => { void session.selectConversation({ conversationId }); focus(); };
}
