import { UiKitProvider, type UiKit } from "@jini-ai/ui/react-kit";
import { KitProvider, Notice, SecretInput, useOverlayContainer, useSecretReveal } from "@jini-ai/ui-kit/react";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { StudioErrorBoundary } from "../app/shell/StudioErrorBoundary.js";
import { createElement, Fragment } from "react";
import type { Root } from "react-dom/client";
import { StudioI18n } from "../app/shell/i18n/StudioI18n.js";
import { createStudioWords, type StudioWords } from "../app/shell/i18n/studio-words.js";
import { createSampleStudioApi, createStudioToolOperations, instrumentStudioApi } from "../shared/api/index.js";
import { createFrontendConnection } from './frontend-connection.js';
import { createProjectionRevisions } from '../shared/api/projections.js';
import { startBrowserTelemetry, watchUncaughtErrors, type StudioObservability } from '../shared/observability/index.js';
import type { StudioApiPort } from "../shared/api/index.js";
import type { StudioRuntime, StudioTrack } from "../shared/api/index.js";
import { studioPageDestinations } from './page-navigation.js';
import { createNavigationController } from "../features/navigate/index.js";
import type { BrowserRoutePort } from "../features/navigate/index.js";
import { bindPageActions, createStudioPageDriver, createChatSession, createWatchMode } from "../features/chat-run/index.js";
import type { StudioChartHost } from '../features/chart-providers/index.js';
import type { StudioCalendarHost } from '../pages/calendar/index.js';
import type { StudioSchedulerHost } from '../pages/automations/index.js';
import type { StudioOfficeHost } from '../pages/office/index.js';
import { WORKSPACE_CANVAS_HANDLE, SIDEBAR_RAIL_HANDLE, HISTORY_BACK_HANDLE, HISTORY_FORWARD_HANDLE, navGroupToggleHandles } from '../shared/navigation/index.js';
import type { Locale, ObserverPort } from '@open-marketing/contracts';
import { applyAppearance, pageTabWriteHandles } from "../shared/ui/index.js";
import type { AppearanceHost } from "../shared/ui/index.js";
import { createThemePacks } from "../themes/packs.js";
import { THEMES, ACCENTS } from "../themes/registry.js";
import { createChatDisplay, type ChatDisplay } from '../shared/ui/chat-display.js';
import { AdminKitProvider } from '@jini-ai/admin/react/kit';
import { defaultScreenConfig, type ScreenAppConfig } from '../features/screen-engines/index.js';
import { browserFrontendStream } from "./adapters/browser.js";
import { studioAdminKit } from '../shared/ui/admin-kit.js';

export const studioUiKit = { components: { SecretInput }, hooks: { useOverlayContainer, useSecretReveal } } satisfies UiKit;

type FrontendTransport = Parameters<typeof bindPageActions>[0]['transport'];
type StudioFrontendTransport = Omit<FrontendTransport, 'openStream'> &
  (Pick<FrontendTransport, 'openStream'> | { fetchStream: typeof fetch });

export interface StudioAppDependencies { readonly root: Root; readonly runtime: StudioRuntime; readonly browser: BrowserRoutePort | null; readonly api?: StudioApiPort; readonly appearance?: AppearanceHost;
  readonly doc?: Document;
  readonly observer?: ObserverPort;
  /** Times page opens, API calls and web vitals; absent in hosts without a server. */
  readonly observability?: StudioObservability;
  readonly charts?: StudioChartHost;
  readonly calendar?: StudioCalendarHost;
  readonly scheduler?: StudioSchedulerHost;
  readonly office?: StudioOfficeHost;
  readonly words?: StudioWords;
  readonly frontend?: { root: HTMLElement; transport: StudioFrontendTransport;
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
      const packs = required.appearance && createThemePacks(required.appearance);
      const appearance = required.appearance && { ...required.appearance, packs };
      if (appearance) applyAppearance(appearance);
      const doc = required.doc ?? required.frontend?.root.ownerDocument;
      let mounted = true;
      let addonRevision = 0;
      let connectorSignIn: string | undefined;
      let reconnectVersion = 0;
      let quietReconnectVersion = 0;
      let signInRequired = false;
      const projections = createProjectionRevisions();
      const addonsChanged = () => { if (!mounted) return; source.sharedReads?.clear(); addonRevision++; paint(); };
      const connection = createFrontendConnection({ timers: required.runtime.timers,
        quietReconnect() { quietReconnectVersion++; paint(); }, changed({ reload, reconnected }) {
        if (!mounted) return;
        if (reload) source.sharedReads?.clear();
        if (reload && reconnected) { reconnectVersion++; addonRevision++; }
        if (reload) {
          const { language, ...otherProjections } = projections;
          for (const projection of Object.values(otherProjections)) projection.invalidate();
          // Startup already reads the saved language. Read it again if a reconnect missed a change.
          if (reconnected) language.invalidate();
        }
        paint();
      } });
      const source = required.api ?? createSampleStudioApi({ runtime: required.runtime });
      const toolOperations = source.toolOperations ?? createStudioToolOperations();
      const { api, runtime } = instrumentStudioApi({ api: { ...source, toolOperations, projections }, runtime: required.runtime, observability: required.observability ?? createNoopObservabilityPort({}) });
      const navigation = createNavigationController({ browser: required.browser, timers: runtime.timers, timeoutMs: 5000, track: runtime.track });
      const stopTelemetry = startTelemetry({ doc, observability: required.observability, navigation });
      const stopErrors = watchStudioErrors({ doc, observability: required.observability, track: runtime.track, screen: navigation.getSnapshot });
      let bridge: ReturnType<typeof bindPageActions> | undefined;
      let watch: ReturnType<typeof createWatchMode> | undefined;
      const screens: ScreenAppConfig = {
        colorScheme: () => appearance?.root?.getAttribute('data-color-scheme') === 'dark' ? 'dark' : 'light',
      };
      const chatDisplay = createChatDisplay({ storage: required.appearance?.storage });
      const session = createChatSession({ api, runtime, observer: required.observer, navigate: input => navigation.apply({ input: input.action }),
        frontendSessionId: () => bridge?.sessionId(), frontendBindToken: () => bridge?.bindToken(), reattachFrontend, watchTurn: input => watch?.turn({ ...input, attached: !!bridge?.sessionId() }) });
      const destinations = required.frontend ? studioPageDestinations({ api, navigation, runtime, root: required.frontend.root, currentRun: session.currentRun,
        readScreen: () => watch?.screen(), visibleItems: () => watch?.visibleItems() ?? [] }) : undefined;
      const page = required.frontend && destinations ? studioPageBinding({ frontend: required.frontend, runtime, currentRun: session.currentRun, chatDisplay, watchMode: () => watch, themePackAction: packs?.dispatch,
        pages: destinations.pages }) : undefined;
      if (page && required.frontend) watch = createWatchMode({ root: required.frontend.root, runtime, page,
        currentRun: session.currentRun, bindToken: () => bridge?.bindToken(), storage: required.appearance?.storage ?? undefined });
      const unsubscribeWatch = session.subscribe({ listener: () => {
        const { status } = session.getSnapshot();
        if (['cancelling', 'cancelled', 'expired', 'unavailable', 'complete'].includes(status)) watch?.end();
      } });
      function requireSignIn() {
        if (!mounted || signInRequired) return;
        signInRequired = true;
        bridge?.close();
        watch?.end();
        paint();
      }
      function openFrontend() {
        const configured = required.frontend?.transport;
        if (!page || !configured) return;
        const transport = 'fetchStream' in configured
          ? { ...configured, openStream: browserFrontendStream({ fetch: configured.fetchStream, onSignInRequired: requireSignIn }) }
          : configured;
        return bindPageActions({ runtime, driver: page.driver, transport,
          currentRun: session.currentRun, navigation: destinations?.tools, watch: watch?.execute, onBound: session.receiveFrontendBinding, onVoided: session.voidFrontendRun, onSurface: session.receiveSurface, onAddonsChanged: addonsChanged, onConnection: input => { if (!input.online) watch?.end(); connection.report(input); },
          onConnectorSignIn: ({ href }) => { connectorSignIn = href; paint(); },
          onProjectionChanged: ({ projection }) => projections[projection].invalidate(),
          onError: () => { /* Individual requests report typed failures via the server relay. */ } });
      }
      async function reattachFrontend({ signal }: { signal: AbortSignal }) {
        if (signal.aborted || !mounted || !bridge || signInRequired) return;
        bridge.close();
        connection.report({ online: false });
        bridge = openFrontend();
        return bridge?.rebind({ signal });
      }
      bridge = openFrontend();
      const controller = runtime.abort();
      const words = required.words ?? createStudioWords();
      let language: { initialLocale: Locale; languageUnavailable: boolean } | undefined;
      function paint() {
        if (!language || !mounted) return;
        const shell = signInRequired ? createElement(StudioSignInRecovery) : createElement(StudioI18n, { screens, api, navigation, session, runtime, appearance, doc, watch, chatDisplay, words, ...language, online: connection.isOnline(), reconnectVersion, quietReconnectVersion, addonRevision, connectorSignIn,
          charts: required.charts ? { host: required.charts, revision: addonRevision } : undefined, calendar: required.calendar, scheduler: required.scheduler, office: required.office });
        const content = createElement(KitProvider, { overlayContainer: doc?.body,
          children: createElement(UiKitProvider, { kit: studioUiKit,
            children: createElement(AdminKitProvider, { kit: studioAdminKit, children: shell }) }) });
        required.root.render(createElement(StudioErrorBoundary, { track: runtime.track, screen: navigation.getSnapshot }, content));
      }
      async function loadLanguage() {
        try {
          const result = await api.workspaceLanguage?.({ signal: controller.signal });
          const initialLocale = result?.ok ? result.value.locale : 'en';
          await words.load({ locale: initialLocale });
          language = { initialLocale, languageUnavailable: result?.ok === false };
        } catch { /* Keep the built-in language available while signalling the failed load. */ language = { initialLocale: 'en', languageUnavailable: true }; }
        paint();
      }
      stopCurrent = () => { mounted = false; connection.dispose(); controller.abort(); toolOperations.dispose(); bridge?.close(); unsubscribeWatch(); watch?.dispose(); page?.dispose(); required.root.unmount(); packs?.clearPaint(); session.dispose(); stopTelemetry(); stopErrors(); navigation.dispose(); };
      void loadLanguage();
    },
    stop() { stopCurrent?.(); stopCurrent = null; },
  };
}

function watchStudioErrors(required: { observability?: StudioObservability; doc: Document | undefined; track: StudioTrack; screen: ReturnType<typeof createNavigationController>['getSnapshot'] }): () => void {
  const host = required.doc?.defaultView;
  if (!host) return () => undefined;
  return watchUncaughtErrors({ host, dropped: () => required.observability?.metric?.({ name: 'capture.dropped', value: 1 }, { kind: 'counter' }), report: error => required.track({ name: 'studio.uncaught_error' }, { properties: { screen: required.screen(), ...error } }) });
}

function startTelemetry(required: { doc: Document | undefined; observability: StudioObservability | undefined;
  navigation: ReturnType<typeof createNavigationController> }): () => void {
  const host = required.doc?.defaultView;
  if (!host || !required.observability) return () => undefined;
  return startBrowserTelemetry({ host, observability: required.observability, pages: required.navigation,
    selector: '#' + WORKSPACE_CANVAS_HANDLE + ' .canvas-content' });
}

function StudioSignInRecovery() {
  return createElement('main', null, createElement(Notice, { tone: 'warning', children: createElement(Fragment, null,
    createElement('h1', null, 'Open Marketing restarted. Sign in again'),
    createElement('p', null, 'In the terminal where Open Marketing is running, press Enter and use the new sign-in link. If you use the desktop app, quit and reopen it.'),
    createElement('a', { href: '/signin' }, 'Get sign-in instructions')) }));
}

/** Browser effects stay in composition. The host publishes only scoped local controls;
 * routes are published explicitly and every business mutation uses the catalog.
 */
function studioPageBinding(required: { frontend: NonNullable<StudioAppDependencies['frontend']>; runtime: StudioRuntime; chatDisplay: ChatDisplay;
  watchMode: NonNullable<Parameters<typeof createStudioPageDriver>[0]['watchMode']>;
  themePackAction?: Parameters<typeof createStudioPageDriver>[0]['themePackAction'];
  pages: Parameters<typeof createStudioPageDriver>[0]['dom']['pages'];
  currentRun: Parameters<typeof createStudioPageDriver>[0]['currentRun'] }): ReturnType<typeof createStudioPageDriver> {
  const frontend = required.frontend;
  return createStudioPageDriver({ dom: { root: frontend.root, pages: required.pages },
    browser: { reducedMotion: frontend.reducedMotion, scroll: frontend.scroll, timers: required.runtime.timers,
      highlightClass: 'agent-highlight', fadeAnimationName: 'agent-highlight-fade', cleanupFallbackMs: 3000 },
    runtime: required.runtime, currentRun: required.currentRun, chatDisplay: required.chatDisplay, themePackAction: required.themePackAction, watchMode: required.watchMode, localWriteHandles: new Set(['appearance-mode', SIDEBAR_RAIL_HANDLE, HISTORY_BACK_HANDLE, HISTORY_FORWARD_HANDLE,
      ...navGroupToggleHandles, ...pageTabWriteHandles, 'email-provider-setup',
      ...THEMES.map(theme => 'appearance-theme-' + theme.id), ...Object.keys(ACCENTS).map(accent => 'appearance-accent-' + accent)]) });
}
