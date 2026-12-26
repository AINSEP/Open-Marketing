import "./pages.js";
import { ChatSurfacesProvider } from "@jini-ai/chat/react";
import { UiKitProvider, type UiKit } from "@jini-ai/ui/react-kit";
import { KitProvider } from "@jini-ai/ui-kit/react";
import { createElement } from "react";
import type { PropsWithChildren } from "react";
import { chatSurfaces } from "../../src/widgets/om-chat/OMChatPane.js";
import { createSampleStudioApi } from "../../src/shared/api/index.js";
import type { ShellProps } from "../../src/app/shell/Shell.hooks.js";
import { createChatSession } from "../../src/features/chat-run/index.js";
import { createNavigationController } from "../../src/features/navigate/index.js";
import type { BrowserRoutePort } from "../../src/features/navigate/index.js";
import { browserRoutes } from "../../src/composition/adapters/browser.js";
import { studioUiKit } from "../../src/composition/index.js";
import { AdminKitProvider } from '@jini-ai/admin/react/kit';
import { studioAdminKit } from '../../src/shared/ui/admin-kit.js';
import { testRuntime } from "./runtime.js";
import { DOCK_OPEN_KEY } from '../../src/app/shell/dock-open.hooks.js';

/** Mirrors the production composition while retaining host effects for assertions. */
export function testStudio(required: { hashRoutes?: boolean; frontendSessionId?: () => string | undefined } = {}) {
  // Each harness is a fresh tab: an earlier case's open dock must not carry over.
  globalThis.sessionStorage?.removeItem(DOCK_OPEN_KEY);
  const restore = required.hashRoutes ? startAtWorkspace() : undefined;
  const timer = testRuntime();
  let route: unknown = "workspaces";
  const browser: BrowserRoutePort = { read() { return route; }, write(input) { route = input.target; return { ok: true, value: input.target }; }, listen() { return () => {}; } };
  const navigation = createNavigationController({ browser: required.hashRoutes ? browserRoutes({ host: window }) : browser, timers: timer.runtime.timers, timeoutMs: 5000 });
  const api = createSampleStudioApi({ runtime: timer.runtime });
  const session = createChatSession({ api, runtime: timer.runtime, frontendSessionId: required.frontendSessionId, navigate: input => navigation.apply({ input: input.action }) });
  const props: ShellProps = { api, session, navigation, runtime: timer.runtime };
  return { props, timer, route: () => route, dispose: () => { session.dispose(); navigation.dispose(); restore?.(); } };
}

function startAtWorkspace(): () => void {
  const href = window.location.href;
  const state: unknown = window.history.state;
  window.history.replaceState(null, '', '#workspaces');
  return () => window.history.replaceState(state, '', href);
}

/** Isolated widget and hook tests have their own React root. */
export function TestChatProviders({ children }: PropsWithChildren) {
  return createElement(TestStudioUi, {
    children: createElement(ChatSurfacesProvider, { surfaces: chatSurfaces, children }) });
}

export function TestStudioUi({ children, kit = studioUiKit }: PropsWithChildren<{ kit?: UiKit }>) {
  return createElement(KitProvider, { overlayContainer: document.body,
    children: createElement(UiKitProvider, { kit,
      children: createElement(AdminKitProvider, { kit: studioAdminKit, children }) }) });
}

/** Model the native focus stack in jsdom for nested modal assertions. */
export function stubStudioDialogs() {
  const openers = new WeakMap<HTMLDialogElement, HTMLElement>();
  const prototype = HTMLDialogElement.prototype;
  const original = Object.getOwnPropertyDescriptors(prototype);
  Object.defineProperties(prototype, {
    show: { configurable: true, value(this: HTMLDialogElement) { openers.set(this, document.activeElement as HTMLElement); this.open = true; this.querySelector('button')?.focus(); } },
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.show(); this.dataset.testModal = 'true'; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; delete this.dataset.testModal; openers.get(this)?.focus(); } },
  });
  return () => {
    for (const method of ['show', 'showModal', 'close']) {
      if (original[method]) Object.defineProperty(prototype, method, original[method]);
      else Reflect.deleteProperty(prototype, method);
    }
  };
}
