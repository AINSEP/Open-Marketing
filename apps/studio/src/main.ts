import "./layers.css";
import { observabilityBrowserSpansPath } from "@open-marketing/contracts";
import { createPluginUiLookController, hasCssScopeSupport } from "@jini-ai/agent-plugins/plugin-ui";
import hostMatchCss from "./host-match.css?inline";
import { createRoot } from "react-dom/client";
import { REMIXICON_STYLESHEET_MARKER } from "@jini-ai/ui";
import remixiconCss from "@jini-ai/ui/remixicon.css?inline";
import { createStudioApp } from "./index.js";
import { browserFrontendRequest, browserRuntime, browserRoutes, browserStorage } from "./composition/adapters/browser.js";
import { createBrowserChartHost } from './features/chart-providers/index.js';
import { createBrowserCalendarHost } from './pages/calendar/index.js';
import { createBrowserSchedulerHost } from './pages/automations/index.js';
import { createBrowserOfficeHost } from './pages/office/index.js';
import { createHttpStudioApi, createStudioToolOperations } from "./shared/api/index.js";
import { faviconSvg } from "./shared/ui/index.js";
import { installCleanRoutes } from "./shared/ui/route-location.js";
import { createStudioObservability, tracedFetch } from "./shared/observability/index.js";
import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/dm-sans";
import "./styles.css";

// Process font URLs through Vite and mark the override before any Jini icon mounts.
const remixiconStyle = document.createElement("style");
remixiconStyle.setAttribute(REMIXICON_STYLESHEET_MARKER, "");
remixiconStyle.textContent = remixiconCss;
document.head.appendChild(remixiconStyle);

// Declare a self-contained icon so the browser does not request a missing /favicon.ico.
const icon = document.createElement('link');
icon.rel = 'icon';
icon.href = 'data:image/svg+xml,' + encodeURIComponent(faviconSvg);
document.head.appendChild(icon);

/** Explicit browser entry; all DOM/time/ID effects are injected at the host boundary. */
const element = document.getElementById("root");
if (element) {
  installCleanRoutes();
  const pluginLooks = createPluginUiLookController({ document }, {
    selectorPrefix: !hasCssScopeSupport({ view: window }),
  });
  pluginLooks.addSheet({ look: 'match-host', css: hostMatchCss });
  const runtime = browserRuntime({ host: window, now: () => Date.now(), nextId: () => crypto.randomUUID() });
  const configured = document.querySelector<HTMLMetaElement>('meta[name="om-server-url"]')?.content;
  const rawFetch = window.fetch.bind(window);
  const observer = { observe: (event: Parameters<import('@open-marketing/contracts').ObserverPort['observe']>[0]) => console.info(event) };
  const baseUrl = configured === '/' ? window.location.origin : configured;
  // Spans are sent with the untraced fetch, so sending them is never traced itself.
  const observability = baseUrl === undefined ? undefined : createStudioObservability({ host: window, send: rawFetch,
    url: new URL(observabilityBrowserSpansPath, baseUrl).href });
  // Replaced on the window so embedded editors and plugin modules are timed and traced too.
  if (observability && baseUrl) window.fetch = tracedFetch({ send: rawFetch, base: baseUrl, observability });
  const browserFetch = window.fetch.bind(window);
  const api = baseUrl === undefined ? undefined : createHttpStudioApi({
    baseUrl, fetch: browserFetch, runtime, observer, toolOperations: createStudioToolOperations(),
  });
  createStudioApp({ root: createRoot(element), browser: browserRoutes({ host: window }), runtime, api, observer, observability,
    charts: api ? createBrowserChartHost({ document, api, runtime,
      importModule: ({ url }) => import(/* @vite-ignore */ url) }) : undefined,
    calendar: api && baseUrl ? createBrowserCalendarHost({ document, runtime, baseUrl,
      importModule: ({ url }) => import(/* @vite-ignore */ url) }) : undefined,
    scheduler: api && baseUrl ? createBrowserSchedulerHost({ document, runtime, baseUrl,
      importModule: ({ url }) => import(/* @vite-ignore */ url) }) : undefined,
    office: api && baseUrl ? createBrowserOfficeHost({ document, runtime, baseUrl,
      importModule: ({ url }) => import(/* @vite-ignore */ url) }) : undefined,
    frontend: api ? { root: element, transport: { baseUrl: '', fetchStream: browserFetch,
      request: browserFrontendRequest({ fetch: browserFetch, runtime, observer }) },
      reducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      scroll: ({ element: target, options }) => target.scrollIntoView(options) } : undefined,
    doc: document,
    appearance: { root: document.documentElement, storage: browserStorage({ host: window }), matchMedia: window.matchMedia.bind(window) },
  }).start();
}
