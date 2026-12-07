import { UiKitProvider, type UiKit } from "@jini-ai/ui/react-kit";
import { KitProvider, SecretInput, useOverlayContainer, useSecretReveal } from "@jini-ai/ui-kit/react";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { StudioErrorBoundary } from "../app/shell/StudioErrorBoundary.js";
import { createElement } from "react";
import type { Root } from "react-dom/client";
import { StudioI18n } from "../app/shell/i18n/StudioI18n.js";
import { createSampleStudioApi, createStudioToolOperations, instrumentStudioApi } from "../shared/api/index.js";
import type { StudioApiPort } from "../shared/api/index.js";
import type { StudioRuntime } from "../shared/api/index.js";
import { studioPageDestinations } from './page-navigation.js';
import { createNavigationController } from "../features/navigate/index.js";
import type { BrowserRoutePort } from "../features/navigate/index.js";
import { bindPageActions, createStudioPageDriver, createChatSession, createWatchMode } from "../features/chat-run/index.js";
import type { StudioChartHost } from '../features/chart-providers/index.js';
import { SIDEBAR_RAIL_HANDLE, HISTORY_BACK_HANDLE, HISTORY_FORWARD_HANDLE, navGroupToggleHandles } from '../shared/navigation/index.js';
import type { Locale, ObserverPort } from '@open-marketing/contracts';
import { applyAppearance, pageTabWriteHandles } from "../shared/ui/index.js";
import type { AppearanceHost } from "../shared/ui/index.js";
import { THEMES, ACCENTS } from "../themes/registry.js";
import { createChatDisplay, type ChatDisplay } from '../shared/ui/chat-display.js';
import { AdminKitProvider } from '@jini-ai/admin/react/kit';
import { studioAdminKit } from '../shared/ui/admin-kit.js';

export const studioUiKit = { components: { SecretInput }, hooks: { useOverlayContainer, useSecretReveal } } satisfies UiKit;

export interface StudioAppDependencies { readonly root: Root; readonly runtime: StudioRuntime; readonly browser: BrowserRoutePort | null; readonly api?: StudioApiPort; readonly appearance?: AppearanceHost;
  readonly doc?: Document;
  readonly observer?: ObserverPort;
  readonly charts?: StudioChartHost;
  readonly frontend?: { root: HTMLElement; transport: Parameters<typeof bindPageActions>[0]['transport'];
    reducedMotion(required: Record<string, never>): boolean;
    scroll(required: { element: Element; options: ScrollIntoViewOptions }): void };
}
/** Sole composition root. Construction is inert; start mounts and creates route/session instances.
 * An injected HTTP adapter replaces the sample API without changing a component.
 * @example createStudioApp({ root, runtime, browser, api }).start()
 */
export function createStudioApp(required: StudioAppDependencies) {
  let stopCurrent: (() => void) | null = null;
  return {
    start() {
      if (stopCurrent) return;
      if (required.appearance) applyAppearance(required.appearance);
      const doc = required.doc ?? required.frontend?.root.ownerDocument;
      let mounted = true;
      let chartRevision = 0;
      let online: boolean | undefined;
      let reconnectVersion = 0;
      const refreshCharts = () => { if (!mounted) return; chartRevision++; paint(); };
      const frontendConnection = (input: { online: boolean }): void => {
        if (!mounted || online === input.online) return;
        if (online === false && input.online) reconnectVersion++;
        online = input.online; paint();
      };
      const source = required.api ?? createSampleStudioApi({ runtime: required.runtime });
      const toolOperations = source.toolOperations ?? createStudioToolOperations();
      const { api, runtime } = instrumentStudioApi({ api: chartAwareApi({ api: { ...source, toolOperations }, changed: refreshCharts }), runtime: required.runtime, observability: createNoopObservabilityPort({}) });
      const navigation = createNavigationController({ browser: required.browser, timers: runtime.timers, timeoutMs: 5000, track: runtime.track });
      let bridge: ReturnType<typeof bindPageActions> | undefined;
      let watch: ReturnType<typeof createWatchMode> | undefined;
      const chatDisplay = createChatDisplay({ storage: required.appearance?.storage });
      const session = createChatSession({ api, runtime, observer: required.observer, navigate: input => navigation.apply({ input: input.action }),
        frontendSessionId: () => bridge?.sessionId(), frontendBindToken: () => bridge?.bindToken(), watchTurn: input => watch?.turn({ ...input, attached: !!bridge?.sessionId() }) });
      const destinations = required.frontend ? studioPageDestinations({ api, navigation, runtime, currentRun: session.currentRun,
        readScreen: () => watch?.screen(), visibleItems: () => watch?.visibleItems() ?? [] }) : undefined;
      const page = required.frontend && destinations ? studioPageBinding({ frontend: required.frontend, runtime, currentRun: session.currentRun, chatDisplay, watchMode: () => watch,
        pages: destinations.pages }) : undefined;
      if (page && required.frontend) watch = createWatchMode({ root: required.frontend.root, runtime, page,
        currentRun: session.currentRun, bindToken: () => bridge?.bindToken(), storage: required.appearance?.storage ?? undefined });
      const unsubscribeWatch = session.subscribe({ listener: () => {
        const { status } = session.getSnapshot();
        if (['cancelling', 'cancelled', 'expired', 'unavailable', 'complete'].includes(status)) watch?.end();
      } });
      if (page && required.frontend) bridge = bindPageActions({ runtime, driver: page.driver, transport: required.frontend.transport,
        currentRun: session.currentRun, navigation: destinations?.tools, watch: watch?.execute, onBound: session.receiveFrontendBinding, onVoided: session.voidFrontendRun, onSurface: session.receiveSurface, onConnection: input => { if (!input.online) watch?.end(); frontendConnection(input); },
        onError: () => { /* Individual requests report typed failures via the server relay. */ } });
      const controller = runtime.abort();
      let language: { initialLocale: Locale; languageUnavailable: boolean } | undefined;
      function paint() {
        if (!language || !mounted) return;
        const shell = createElement(StudioI18n, { api, navigation, session, runtime, appearance: required.appearance, doc, watch, chatDisplay, ...language, online, reconnectVersion,
          charts: required.charts ? { host: required.charts, revision: chartRevision } : undefined });
        const content = createElement(KitProvider, { overlayContainer: doc?.body,
          children: createElement(UiKitProvider, { kit: studioUiKit,
            children: createElement(AdminKitProvider, { kit: studioAdminKit, children: shell }) }) });
        required.root.render(createElement(StudioErrorBoundary, { track: runtime.track, screen: navigation.getSnapshot }, content));
      }
      async function loadLanguage() {
        try {
          const result = await api.workspaceLanguage?.({ signal: controller.signal });
          language = { initialLocale: result?.ok ? result.value.locale : 'en', languageUnavailable: result?.ok === false };
        } catch { language = { initialLocale: 'en', languageUnavailable: true }; }
        paint();
      }
      stopCurrent = () => { mounted = false; controller.abort(); toolOperations.dispose(); bridge?.close(); unsubscribeWatch(); watch?.dispose(); page?.dispose(); required.root.unmount(); session.dispose(); navigation.dispose(); };
      void loadLanguage();
    },
    stop() { stopCurrent?.(); stopCurrent = null; },
  };
}

/** Browser effects stay in composition. The host publishes only scoped local controls;
 * routes are published explicitly and every business mutation uses the catalog.
 */
function studioPageBinding(required: { frontend: NonNullable<StudioAppDependencies['frontend']>; runtime: StudioRuntime; chatDisplay: ChatDisplay;
  watchMode: NonNullable<Parameters<typeof createStudioPageDriver>[0]['watchMode']>;
  pages: Parameters<typeof createStudioPageDriver>[0]['dom']['pages'];
  currentRun: Parameters<typeof createStudioPageDriver>[0]['currentRun'] }): ReturnType<typeof createStudioPageDriver> {
  const frontend = required.frontend;
  return createStudioPageDriver({ dom: { root: frontend.root, pages: required.pages },
    browser: { reducedMotion: frontend.reducedMotion, scroll: frontend.scroll, timers: required.runtime.timers,
      highlightClass: 'agent-highlight', fadeAnimationName: 'agent-highlight-fade', cleanupFallbackMs: 3000 },
    runtime: required.runtime, currentRun: required.currentRun, chatDisplay: required.chatDisplay, watchMode: required.watchMode, localWriteHandles: new Set(['appearance-mode', SIDEBAR_RAIL_HANDLE, HISTORY_BACK_HANDLE, HISTORY_FORWARD_HANDLE,
      ...navGroupToggleHandles, ...pageTabWriteHandles,
      ...THEMES.map(theme => 'appearance-theme-' + theme.id), ...Object.keys(ACCENTS).map(accent => 'appearance-accent-' + accent)]) });
}
/** Plugin mutations refresh one chat-owned inventory; other API effects remain with their owner. */
function chartAwareApi(required: { api: StudioApiPort; changed(): void }): StudioApiPort {
  const { api } = required;
  if (!api.tool || !api.operation) return api;
  const pending = new Set<string>();
  return { ...api,
    async tool(input) {
      const { name, operationId } = input.call;
      if (['addons_install', 'addons_set_enabled', 'addons_uninstall'].includes(name)) {
        if (pending.size >= 100) pending.delete(pending.values().next().value!);
        pending.add(operationId);
      }
      const result = await api.tool!(input);
      if (result.ok && result.value.status === 'completed' && pending.delete(operationId)) required.changed();
      return result;
    },
    async operation(input) {
      const result = await api.operation!(input);
      if (result.ok && result.value.operationId === input.operationId && result.value.status !== 'pending' && pending.delete(input.operationId)
        && result.value.status === 'completed') required.changed();
      return result;
    },
  };
}
