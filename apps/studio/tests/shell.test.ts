/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { afterEach, it, expect, vi } from "vitest";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";
import { act, fireEvent, render as renderRoot, renderHook, screen, cleanup, waitFor, within } from "@testing-library/react";
import { renderWithStudioUi as render } from './support/render.js';
import { userEvent } from "@testing-library/user-event";
import { Shell } from "../src/app/shell/Shell.js";
import { LocalAccessSettings } from "../src/app/shell/LocalAccessSettings.js";
import { pageTabWriteHandles, usePortSnapshot } from "../src/shared/ui/index.js";
import { testStudio } from "./support/studio.js";
import type { StudioApiPort } from "../src/shared/api/index.js";
import { bindSidebarEmptyClickToggle, isEmptySidebarClick } from "../src/app/shell/sidebar-blank-click.hooks.js";
import { createStudioApp } from "../src/composition/index.js";
import { browserRoutes } from "../src/composition/adapters/browser.js";
import { createNavigationController } from "../src/features/navigate/index.js";
import { createSampleStudioApi } from "../src/shared/api/index.js";
import { testRuntime } from "./support/runtime.js";
import { THEMES, ACCENTS } from "../src/themes/registry.js";
import { currentRoute, goToRoute } from '../src/shared/ui/route-location.js';

// jsdom 27.2.0 has no CSS.escape; user-event radio arrow-key navigation needs it. Test-env shim only.
if (!(window as unknown as { CSS?: { escape?: unknown } }).CSS?.escape) {
  Object.defineProperty(window, "CSS", { configurable: true, value: { escape: ((value: string) => value.replace(/[^a-zA-Z0-9_\u00A0-\uFFFF-]/g, character => "\\" + character)) satisfies typeof CSS.escape } });
}

function mountShellStyles() {
  const stylesheet = document.createElement("style");
  stylesheet.dataset.shellFixture = "true";
  // FileURL keeps Vite from rewriting this fixture read into a browser asset URL.
  stylesheet.textContent = ["../src/styles.css", "../src/widgets/om-chat/chat.css"]
    .map(path => readFileSync(new FileURL(path, import.meta.url), "utf8"))
    .join("\n")
    .replace(/^@import\s+[^;]+;/gm, "");
  document.head.append(stylesheet);
}
afterEach(() => {
  cleanup();
  document.querySelector("style[data-shell-fixture]")?.remove();
  sessionStorage.clear();
});
it.each(['works', 'is blocked'])("keeps the chat dock open across a reload when tab storage %s", async storage => {
  const blocked = () => { throw new Error('Fixture storage blocked'); };
  const spies = storage === 'works' ? [] : [vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked),
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)];
  const host = testStudio();
  try {
    const user = userEvent.setup(); const first = render(createElement(Shell, host.props));
    await screen.findByText("Local sandbox · preview");
    await user.click(screen.getByRole("button", { name: "Open assistant" }));
    expect(screen.getByRole("button", { name: "Close assistant" })).toBeDefined();
    first.unmount();
    render(createElement(Shell, host.props));
    await screen.findByText("Local sandbox · preview");
    expect(screen.getByRole("button", { name: storage === 'works' ? "Close assistant" : "Open assistant" })).toBeDefined();
  } finally { spies.forEach(spy => spy.mockRestore()); host.dispose(); }
});
it("left navigation changes the center canvas and labels every route as sample data", async () => {
  const host = testStudio();
  try {
    const user = userEvent.setup(); render(createElement(Shell, host.props));
    await screen.findByText("Local sandbox · preview");
    expect(screen.getByRole("heading", { name: "What do you want to do?", level: 2 })).toBeDefined();
    expect(screen.getByRole("navigation", { name: "Features" })).toBeDefined();
    const canvas = screen.getByRole("main", { name: "Workspace canvas" });
    expect(canvas).toBeDefined();
    expect([canvas.id, canvas.dataset.agentElement, canvas.dataset.agentRole, canvas.dataset.agentPage]).toEqual(["workspace-canvas", "workspace-canvas", "region", "workspaces"]);
    const rail = screen.getByRole("button", { name: "Collapse sidebar" });
    expect([rail.dataset.agentElement, rail.dataset.agentRole, rail.dataset.agentLabel]).toEqual(["sidebar-rail-toggle", "button", "Collapse sidebar"]);
    for (const label of ["Creative", "Media", "Campaigns", "Measure", "Activity", "Settings"]) expect(screen.getByRole("link", { name: label })).toBeDefined();
    for (const label of ["Agent Plugins", "Skills", "Plugins"]) expect(within(screen.getByRole("region", { name: "ADD-ONS" })).getByRole("link", { name: label })).toBeDefined();
    expect(screen.getByRole("link", { name: "Connectors" }).getAttribute("href")).toBe("#/connect");
    expect(screen.queryByRole("link", { name: "Integrations" })).toBeNull();
    await user.click(screen.getByRole("link", { name: "Campaigns" }));
    const heading = screen.getByRole("heading", { name: "Campaigns", level: 1 });
    expect(document.activeElement).toBe(heading);
    expect(canvas.dataset.agentPage).toBe("campaigns");
    expect(screen.getByRole("link", { name: "Campaigns" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByText("The ritual starts here")).toBeDefined();
    expect(host.route()).toBe("campaigns");
  } finally { host.dispose(); }
});
it("names the open page in the browser tab title", async () => {
  const host = testStudio();
  try {
    const user = userEvent.setup(); render(createElement(Shell, { ...host.props, doc: document }));
    await screen.findByText("Local sandbox · preview");
    await user.click(screen.getByRole("link", { name: "Campaigns" }));
    expect(document.title).toBe("Campaigns · Open Marketing");
    await user.click(screen.getByRole("link", { name: "Media" }));
    expect(document.title).toBe("Media · Open Marketing");
  } finally { host.dispose(); }
});
it("renders Agent Plugins and opens chat with the published Jini surfaces", async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    expect(await screen.findByRole("heading", { name: "What do you want to do?", level: 2 })).toBeDefined();
    expect(screen.getByRole("navigation", { name: "Features" })).toBeDefined();
    await user.click(screen.getByRole("link", { name: "Agent Plugins" }));
    expect(await screen.findByRole("heading", { name: "Agent Plugins", level: 1 })).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Open assistant" }));
    expect(screen.getByRole("complementary", { name: "Assistant" })).toBeDefined();
  } finally { host.dispose(); window.location.hash = ''; }
});


it("renders a recorded paused campaign from the connected snapshot without richer page data", async () => {
  const host = testStudio();
  const original = await host.props.api.snapshot({});
  if (!original.ok) throw new Error("Expected snapshot fixture");
  const { pages: _pages, ...snapshot } = original.value;
  const campaign = { id: "campaign", title: "Fixture campaign", status: "paused", detail: "Paused readback received" };
  const api = { ...host.props.api, snapshot: async () => ({ ok: true, value: { ...snapshot, mode: "connected", rows: { ...snapshot.rows, campaigns: [campaign] } } } as const) };
  try {
    const user = userEvent.setup(); render(createElement(Shell, { ...host.props, api }));
    await user.click(screen.getByRole("link", { name: "Campaigns" }));
    expect(await screen.findByRole("heading", { name: campaign.title })).toBeDefined();
    expect(screen.getByText(campaign.detail)).toBeDefined();
    expect(screen.queryByText("No campaigns yet")).toBeNull();
  } finally { host.dispose(); }
});

it("renders the connected allowance and activity rows without optional page data", async () => {
  const host = testStudio();
  const original = await host.props.api.snapshot({});
  if (!original.ok) throw new Error("Expected snapshot fixture");
  const { pages: _pages, ...snapshot } = original.value;
  const activity = { id: "submission", title: "Sandbox lead accepted", status: "accepted", detail: "Subject fixture" };
  const allowance = { daily: { currency: "USD", minorUnits: 1100 }, remaining: { currency: "USD", minorUnits: 900 }, timezone: "UTC" };
  const api = { ...host.props.api, snapshot: async () => ({ ok: true, value: { ...snapshot, mode: "connected", allowance, rows: { ...snapshot.rows, activity: [activity] } } } as const) };
  try {
    const user = userEvent.setup(); render(createElement(Shell, { ...host.props, api }));
    await user.click(await screen.findByRole("link", { name: "Settings" }));
    await user.click(await screen.findByRole("tab", { name: "Allowance" }));
    expect(await screen.findByRole("heading", { name: "Generation allowance" })).toBeDefined();
    const changeLimit = screen.getByRole("button", { name: "Change limit" });
    expect(changeLimit.closest('[data-generation-allowance]')?.getAttribute('data-agent-private')).toBe('');
    expect(screen.getByText("$11.00/day")).toBeDefined();
    expect(screen.getByText("$9.00")).toBeDefined();
    expect(screen.getByText("UTC")).toBeDefined();
    await act(async () => { await host.props.navigation.apply({ input: { kind: 'navigate', actionId: 'open-activity', target: 'activity' } }); });
    await user.click(await screen.findByRole("tab", { name: "Activity" }));
    expect(await screen.findByRole("heading", { name: activity.title })).toBeDefined();
    expect(screen.getByText(activity.detail)).toBeDefined();
  } finally { host.dispose(); }
});

it.each(['before', 'after'])('retries a failed add-on read that settles %s reconnecting with the same revision', async timing => {
  const host = testStudio();
  const fixture = await host.props.api.snapshot({});
  if (!fixture.ok) throw new Error('Expected snapshot fixture');
  const addonApi = host.props.api.addons!;
  const delayed = Promise.withResolvers<Awaited<ReturnType<typeof addonApi.list>>>();
  const failure = { ok: false as const, error: { code: 'unavailable' as const, message: 'Server response unavailable', retryable: true } };
  let offline = false;
  let failedReads = 0;
  const list: typeof addonApi.list = async input => {
    if (!offline) return addonApi.list(input);
    failedReads++;
    return delayed.promise;
  };
  const props = { ...host.props, api: { ...host.props.api, addons: { ...addonApi, list },
    snapshot: async () => ({ ok: true as const, value: { ...fixture.value, mode: 'connected' as const } }) } };
  try {
    const view = render(createElement(Shell, { ...props, online: true }));
    act(() => props.navigation.select({ target: '/addons/agent-plugins' }));
    await screen.findByRole('listitem', { name: 'Sample key service' });
    offline = true;
    view.rerender(createElement(Shell, { ...props, online: false }));
    expect(screen.getByText('Reconnecting to server')).toBeDefined();
    // Coming back to the window reads the list again.
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(failedReads).toBeGreaterThan(0));
    if (timing === 'before') {
      delayed.resolve(failure);
      await screen.findByText('Server response unavailable');
    }
    offline = false;
    view.rerender(createElement(Shell, { ...props, online: true }));
    expect(screen.queryByText('Reconnecting to server')).toBeNull();
    if (timing === 'after') await act(async () => { delayed.resolve(failure); await delayed.promise; });
    await waitFor(() => expect(screen.queryByText('Server response unavailable')).toBeNull());
    expect(screen.getByRole('listitem', { name: 'Sample key service' })).toBeDefined();
  } finally { host.dispose(); }
});

it('retries a failed add-on read after a quick reconnect without refreshing the workspace', async () => {
  const { runtime } = testRuntime();
  const sample = createSampleStudioApi({ runtime });
  const addons = sample.addons!;
  const snapshot = vi.fn(async () => {
    const result = await sample.snapshot({});
    if (!result.ok) throw new Error('Expected snapshot fixture');
    return { ok: true as const, value: { ...result.value, mode: 'connected' as const } };
  });
  const delayed = Promise.withResolvers<Awaited<ReturnType<typeof addons.list>>>();
  const list = vi.fn<typeof addons.list>(async () => ({ ok: true, value: { items: [
    { id: 'fixture-plugin', kind: 'plugin', name: 'Fixture plugin', description: 'Fixture package', version: '1', revision: '1', enabled: true },
  ], cursor: null } }));
  const sources: EventTarget[] = [];
  const container = document.createElement('div');
  document.body.append(container);
  const oldUrl = window.location.href;
  const oldState = window.history.state;
  window.history.replaceState(null, '', '#/addons/plugins');
  const app = createStudioApp({ runtime, root: createRoot(container), api: { ...sample, snapshot, addons: { ...addons, list: input => input.query.kind === 'plugin' ? list(input) : addons.list(input) } },
    browser: browserRoutes({ host: window }),
    frontend: { root: container, reducedMotion: () => true, scroll() {}, transport: { baseUrl: '', openStream() {
      const source = Object.assign(new EventTarget(), { close() {} });
      sources.push(source);
      return source as unknown as EventSource;
    } } },
  });
  const attach = ({ sessionId }: { sessionId: string }) => sources.at(-1)!.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ type: 'attached', sessionId, bindToken: 'fixture', changes: 'revision.0' }),
  }));
  try {
    await act(async () => { app.start(); attach({ sessionId: 'initial' }); });
    await screen.findByRole('listitem', { name: 'Fixture plugin' });
    const snapshots = snapshot.mock.calls.length;
    list.mockClear();
    list.mockImplementationOnce(() => delayed.promise);
    await act(async () => { sources[0].dispatchEvent(new Event('error')); });
    // Coming back to the window reads the list again.
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(list).toHaveBeenCalledOnce();
    await act(async () => { attach({ sessionId: 'recovered' }); });
    expect(sources).toHaveLength(2);
    expect(screen.queryByText('Reconnecting to server')).toBeNull();
    await act(async () => {
      delayed.resolve({ ok: false, error: { code: 'unavailable', message: 'Server response unavailable', retryable: true } });
    });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Server response unavailable')).toBeNull();
    expect(screen.getByRole('listitem', { name: 'Fixture plugin' })).toBeDefined();
    expect(snapshot).toHaveBeenCalledTimes(snapshots);
  } finally {
    await act(async () => { app.stop(); });
    container.remove();
    window.history.replaceState(oldState, '', oldUrl);
  }
});

it("refreshes the open add-on view on reattachment and preserves the search and hydrated chat", async () => {
  const host = testStudio();
  const original = await host.props.api.snapshot({});
  if (!original.ok) throw new Error("Expected snapshot fixture");
  let offline = false;
  const fail = { ok: false as const, error: { code: "unavailable" as const, message: "Fixture server offline", retryable: true } };
  const addonApi = host.props.api.addons!;
  const snapshot = vi.fn(async () => ({ ok: true, value: { ...original.value, mode: "connected" } } as const));
  const addons = { ...addonApi, list: async (input: Parameters<typeof addonApi.list>[0]) => offline ? fail : addonApi.list(input) };
  const props = { ...host.props, api: { ...host.props.api, snapshot, addons } };
  const hydrate = vi.spyOn(props.session, "hydrate");
  try {
    const user = userEvent.setup(); const view = render(createElement(Shell, props));
    await screen.findByRole("navigation", { name: "Features" });
    act(() => props.navigation.select({ target: "/addons/agent-plugins" }));
    await screen.findByRole("listitem", { name: "Sample key service" });
    await user.type(screen.getByRole("searchbox", { name: "Search add-ons" }), "Sample key");
    offline = true; view.rerender(createElement(Shell, { ...props, online: false }));
    expect(screen.getByText("Reconnecting to server")).toBeDefined();
    // Coming back to the window reads the list again.
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await screen.findByText("Fixture server offline");
    offline = false; view.rerender(createElement(Shell, { ...props, online: true, reconnectVersion: 1 }));
    await waitFor(() => expect(screen.queryByText("Fixture server offline")).toBeNull());
    expect(await screen.findByRole("listitem", { name: "Sample key service" })).toBeDefined();
    expect((screen.getByRole("searchbox", { name: "Search add-ons" }) as HTMLInputElement).value).toBe("Sample key");
    expect(snapshot).toHaveBeenCalledTimes(2);
    expect(hydrate).toHaveBeenCalledTimes(1);
  } finally { hydrate.mockRestore(); host.dispose(); }
});

it("stacks the package inspector at narrow widths and keeps the code pane independently scrollable", () => {
  mountShellStyles();
  const style = document.querySelector<HTMLStyleElement>("style[data-shell-fixture]")!;
  const rules = Array.from(style.sheet!.cssRules);
  const mobile = rules.filter(rule => rule instanceof CSSMediaRule)
    .find(rule => rule.conditionText === "(max-width: 600px)" && rule.cssText.includes(".package-file-browser")) as CSSMediaRule;
  expect(Array.from(mobile.cssRules).find(rule => (rule as CSSStyleRule).selectorText === ".package-file-browser")?.cssText).toContain("flex-direction: column");
  expect(rules.find(rule => (rule as CSSStyleRule).selectorText === ".package-code-scroll")?.cssText).toContain("overflow: auto");
});
it("scrolls the navigation instead of the sidebar so the rail toggle stays at the viewport bottom", () => {
  mountShellStyles();
  const style = document.querySelector<HTMLStyleElement>("style[data-shell-fixture]")!;
  const rules = Array.from(style.sheet!.cssRules) as CSSStyleRule[];
  const rule = ({ selector }: { selector: string }) => rules.find(item => item.selectorText === selector);
  expect(rule({ selector: ".sidebar-inner" })?.style.overflow).toBe("hidden");
  expect(rule({ selector: ".nav-groups" })?.style.overflowY).toBe("auto");
  expect(rule({ selector: ".nav-groups" })?.style.minHeight).toBe("0");
  expect(rule({ selector: ".sidebar-footer" })?.style.flexShrink).toBe("0");
});

it("reads subscription-time changes, keeps a stable subscription and releases replaced stores", () => {
  let snapshot = "workspaces";
  const listeners = new Set<() => void>();
  const unsubscribe = vi.fn(() => listeners.clear());
  const port: Parameters<typeof usePortSnapshot<string>>[0] = { getSnapshot: () => snapshot, subscribe: vi.fn((input: { listener: () => void }) => {
    snapshot = "campaigns"; listeners.add(input.listener); return unsubscribe;
  }) };
  const view = renderHook(usePortSnapshot<string>, { initialProps: port });
  expect(view.result.current).toBe("campaigns");
  act(() => { snapshot = "creative"; for (const listener of listeners) listener(); });
  expect(view.result.current).toBe("creative");
  view.rerender({ ...port }); expect(port.subscribe).toHaveBeenCalledTimes(1);
  const nextUnsubscribe = vi.fn();
  const next = { getSnapshot: () => "activity", subscribe: vi.fn((_input: { listener: () => void }) => nextUnsubscribe) };
  view.rerender(next);
  expect(view.result.current).toBe("activity"); expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(listeners.size).toBe(0); expect(next.subscribe).toHaveBeenCalledTimes(1);
  view.unmount(); expect(nextUnsubscribe).toHaveBeenCalledTimes(1);
});
it.each([
  ["sample", "Sample data", "Local sandbox · preview"],
  ["unavailable", "Unavailable", "Server unavailable"],
] as const)("presents %s as one dismissible connection toast", async (mode, _badge, sidebar) => {
  const host = testStudio();
  const original = await host.props.api.snapshot({});
  if (!original.ok) throw new Error("Expected sample fixture");
  const api = { ...host.props.api, snapshot: async () => ({ ok: true, value: { ...original.value, mode } } as const) };
  try {
    render(createElement(Shell, { ...host.props, api }));
    expect((await screen.findByText(sidebar)).closest(".connection-toast")).not.toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(document.querySelector(".sidebar .connection")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(sidebar)).toBeNull();
    expect(screen.queryByText("Connection pending")).toBeNull();
    expect(screen.queryByText("Server status unconfirmed")).toBeNull();
  } finally { host.dispose(); }
});

it("does not show a workspace label under the brand", async () => {
  const host = testStudio();
  const original = await host.props.api.snapshot({});
  if (!original.ok) throw new Error("Expected sample fixture");
  const api = { ...host.props.api, snapshot: async () => ({ ok: true, value: { ...original.value, workspace: "Ritual Studio" } } as const) };
  try {
    render(createElement(Shell, { ...host.props, api }));
    expect(await screen.findByRole("navigation", { name: "Features" })).toBeDefined();
    for (const text of ["Ritual Studio", "My workspace", "Marketing workspace"]) expect(screen.queryByText(text)).toBeNull();
  } finally { host.dispose(); }
});

it("shows Connecting only while loading and Unavailable on timeout", async () => {
  const host = testStudio();
  const api = { ...host.props.api, snapshot: () => new Promise<never>(() => {}) };
  try {
    render(createElement(Shell, { ...host.props, api }));
    expect(screen.getByText("Connecting to server")).toBeDefined();
    act(() => host.timer.advance({ ms: 10000 }));
    expect(screen.getByText("Server unavailable")).toBeDefined();
    expect(screen.getByRole("alert").textContent).toContain("timed out");
  } finally { host.dispose(); }
});

it("shows Unavailable when a snapshot fails", async () => {
  const host = testStudio();
  const api = { ...host.props.api, snapshot: async () => ({ ok: false, error: { code: "unavailable", message: "fixture", retryable: false } } as const) };
  try {
    render(createElement(Shell, { ...host.props, api }));
    expect(await screen.findByText("Server unavailable")).toBeDefined();
  } finally { host.dispose(); }
});

it("shows one failed-load message with Try again, then the page once the read works", async () => {
  const host = testStudio();
  const original = await host.props.api.snapshot({});
  let reads = 0;
  const api = { ...host.props.api, snapshot: async () => reads++ ? original : ({ ok: false, error: { code: "unavailable", message: "fixture", retryable: false } } as const) };
  try {
    const user = userEvent.setup();
    render(createElement(Shell, { ...host.props, api }));
    expect(await screen.findByText("Could not load the workspace.")).toBeDefined();
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText("Server unavailable")).toBeNull());
    expect(screen.queryByText("Could not load the workspace.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  } finally { host.dispose(); }
});

it("keeps Settings open when the workspace could not be loaded", async () => {
  const host = testStudio();
  const api = { ...host.props.api, snapshot: async () => ({ ok: false, error: { code: "unavailable", message: "fixture", retryable: false } } as const) };
  try {
    render(createElement(Shell, { ...host.props, api }));
    expect(await screen.findByText("Could not load the workspace.")).toBeDefined();
    await act(async () => host.props.navigation.select({ target: "settings" }));
    expect(await screen.findByRole("tab", { name: "Local access" })).toBeDefined();
    expect(screen.queryByText("Could not load the workspace.")).toBeNull();
  } finally { host.dispose(); }
});

it("replaces the local access choices with Try again while the setting cannot be read", async () => {
  const host = testStudio();
  let reads = 0;
  const localAccess = {
    read: async () => reads++ ? ({ ok: true, value: { localAccess: "open" } } as const) : ({ ok: false, error: { code: "unavailable", message: "fixture", retryable: true } } as const),
    lock: async () => ({ ok: false, error: { code: "unavailable", message: "fixture", retryable: true } } as const),
    requestOpen: async () => ({ ok: false, error: { code: "unavailable", message: "fixture", retryable: true } } as const),
  };
  try {
    const user = userEvent.setup();
    render(createElement(LocalAccessSettings, { api: { ...host.props.api, localAccess }, runtime: host.props.runtime }));
    expect(await screen.findByText("Local access unavailable")).toBeDefined();
    expect(screen.queryByRole("radio")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getAllByRole("radio")).toHaveLength(2));
    expect(screen.queryByText("Local access unavailable")).toBeNull();
  } finally { host.dispose(); }
});

it("rejects malformed snapshot data instead of claiming a connection", async () => {
  const host = testStudio();
  // Deliberately tainted adapter output exercises the Shell's existing parse boundary.
  const api = { ...host.props.api, snapshot: async () => ({ ok: true, value: { mode: "connected", workspace: "Fixture" } }) } as unknown as StudioApiPort;
  try {
    render(createElement(Shell, { ...host.props, api }));
    expect(await screen.findByText("Server unavailable")).toBeDefined();
    expect(screen.queryByText("Connected")).toBeNull();
  } finally { host.dispose(); }
});

it("keeps the Appearance page usable before workspace data arrives", async () => {
  const host = testStudio({ hashRoutes: true });
  const root = document.createElement("div");
  const storage = { getItem: vi.fn(() => null), setItem: vi.fn() };
  const api = { ...host.props.api, snapshot: () => new Promise<never>(() => {}) };
  try {
    const user = userEvent.setup();
    render(createElement(Shell, { ...host.props, api, appearance: { root, storage } }));
    await user.click(screen.getByRole("link", { name: "Appearance" }));
    const select = await screen.findByRole("combobox", { name: "Appearance" });
    await user.selectOptions(select, "dark");
    expect(root.getAttribute("data-color-scheme")).toBe("dark");
    expect(storage.setItem).toHaveBeenLastCalledWith("om.appearance.v1", "dark");
    await user.selectOptions(select, "system");
    expect(root.getAttribute("data-color-scheme")).toBe("light");
  } finally { host.dispose(); }
});

it("offers one Appearance picker with live theme previews and keyboard-operated accents", async () => {
  const host = testStudio({ hashRoutes: true }); const root = document.createElement("div");
  const values = new Map<string, string>();
  const storage: Pick<Storage, 'getItem' | 'setItem'> = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  try {
    const user = userEvent.setup(); const view = render(createElement(Shell, { ...host.props, appearance: { root, storage } }));
    await user.click(screen.getByRole("link", { name: "Appearance" }));
    expect(await screen.findAllByRole("group", { name: "Theme" })).toHaveLength(1);
    expect(screen.getAllByRole("group", { name: "Accent" })).toHaveLength(1);
    expect(screen.queryByRole("radio", { name: "Quiet" })).toBeNull();
    for (const { label, id } of THEMES) {
      await user.click(screen.getByRole("radio", { name: label }));
      expect(root.getAttribute("data-admin-theme")).toBe(id); expect(values.get("om.admin-theme.v1") ?? "modernist").toBe(id);
      expect(screen.getByRole("radio", { name: label }).getAttribute("data-agent-element")).toBe("appearance-theme-" + id);
    }
    await user.click(screen.getByRole("radio", { name: "Glass" }));
    const blue = screen.getByRole("radio", { name: "Blue" }); blue.focus(); await user.keyboard(" ");
    expect(root.getAttribute("data-accent")).toBe("blue"); expect(blue.getAttribute("data-agent-element")).toBe("appearance-accent-blue");
    await user.keyboard("{ArrowRight}"); expect(root.getAttribute("data-accent")).toBe("violet");
    await user.selectOptions(screen.getByRole("combobox", { name: "Appearance" }), "dark");
    expect(view.container.querySelector('[data-theme-preview="glass"]')?.getAttribute("data-scheme")).toBe("dark");
    expect(root.getAttribute("data-color-scheme")).toBe("dark");
    await user.click(screen.getByRole("radio", { name: "Modern" })); expect(root.hasAttribute("data-accent")).toBe(false);
    await user.click(screen.getByRole("radio", { name: "Glass" })); expect(root.getAttribute("data-accent")).toBe("violet");
    await user.click(screen.getByRole("radio", { name: "Theme default" })); expect(root.hasAttribute("data-accent")).toBe(false);
    expect(view.container.querySelectorAll('[data-theme-preview]')).toHaveLength(THEMES.length);
  } finally { host.dispose(); }
}, 20000);

/** Real app composition and Jini bridge; only root rendering, transport and time are fixtures.
 * The held event stream ends on disposal. No model, vendor or network request can run.
 */
async function composedAppearanceFixture() {
  const timer = testRuntime(); const now = vi.fn(() => 1000); const runtime = { ...timer.runtime, clock: { now } };
  const container = document.createElement("div"); document.body.append(container);
  const appearanceRoot = document.createElement("div"); const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: vi.fn<Storage['setItem']>((key: string, value: string) => { values.set(key, value); }) } satisfies Pick<Storage, 'getItem' | 'setItem'>;
  const source = Object.assign(new EventTarget(), { close: vi.fn() }); const scroll = vi.fn();
  const responses: { invocationId: string; ok: boolean; message?: string; output?: unknown }[] = [];
  let view: { unmount(): void } | undefined;
  let invocation = 0;
  const sample = createSampleStudioApi({ runtime }); const tool = vi.fn(sample.tool!); const mediaWrite = vi.fn(async () => { throw new Error('Unexpected media write'); });
  const events = vi.fn<StudioApiPort['events']>(async function* ({ signal }) {
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  });
  const api: StudioApiPort = { ...sample, tool, media: { list: async () => ({ ok: true, value: { items: [], cursor: null } }), contentUrl: () => '',
    restore: mediaWrite, purge: mediaWrite, saveDetails: mediaWrite },
    async start() { return { ok: true, value: { runId: "appearance-run", status: "pending", expiresAt: 301000 } }; },
    events,
  };
  const app = createStudioApp({ runtime, api, appearance: { root: appearanceRoot, storage },
    root: { render(children: ReactNode) { view = renderRoot(children, { container }); }, unmount() { view?.unmount(); } },
    browser: browserRoutes({ host: window }),
    frontend: { root: container, reducedMotion: () => true, scroll,
      transport: { baseUrl: "", openStream: () => source as unknown as EventSource,
        request: async input => { responses.push(JSON.parse(String(input.init.body))); return new Response("{}", { status: 200 }); } } },
  });
  function frame(required: { input: unknown }) { source.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(required.input) })); }
  window.history.replaceState(null, '', '#appearance');
  await act(async () => { app.start(); frame({ input: { type: "attached", sessionId: "appearance-frontend", bindToken: "fixture-token" } }); });
  const actions = { container, root: appearanceRoot, values, storage, now, responses, tool, mediaWrite, scroll,
    async startRun() {
      await screen.findByText("Local sandbox · preview");
      fireEvent.click(screen.getByRole("button", { name: "Open assistant" }));
      const dock = within(screen.getByRole("complementary", { name: "Assistant" }));
      // This fixture needs an active run to bind page calls; typing is covered by the chat tests.
      fireEvent.change(await dock.findByPlaceholderText("Ask the assistant to do something…"), { target: { value: "Fixture appearance request" } });
      fireEvent.click(dock.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(events).toHaveBeenCalledWith(expect.objectContaining({ runId: "appearance-run" })));
      fireEvent.click(screen.getByRole("button", { name: "Close assistant" }));
    },
    async call({ handle = '', capabilityId, input }: { handle?: string; capabilityId?: string; input?: object }) {
      return actions.response({ invocationId: await actions.invoke({ handle, capabilityId, input }) });
    },
    async invoke(required: { handle: string; option?: string; capabilityId?: string; input?: object }) {
      const invocationId = "appearance-" + ++invocation;
      await act(async () => { frame({ input: { type: "invocation", invocationId, runId: "appearance-run", frontendSessionId: "appearance-frontend",
        capabilityId: required.capabilityId ?? (required.option ? "page.select_option" : "page.click"), input: required.input ?? (required.option ? { handle: required.handle, option: required.option } : { handle: required.handle }) } }); });
      return invocationId;
    },
    async response(required: { invocationId: string }) {
      await waitFor(() => expect(responses.find(response => response.invocationId === required.invocationId)).toBeDefined());
      return responses.find(response => response.invocationId === required.invocationId)!;
    },
    async dispose() { await act(async () => { app.stop(); }); container.remove(); window.history.replaceState(null, '', '/'); expect(source.close).toHaveBeenCalledOnce(); },
  };
  return actions;
}

it('lists Studio destinations and acknowledges the rendered campaign selected by navigation', async () => {
  const f = await composedAppearanceFixture();
  const call = async (request: { capabilityId: string; input: object }) =>
    f.response({ invocationId: await f.invoke({ ...request, handle: '' }) });
  try {
    await f.startRun();
    expect(await call({ capabilityId: 'navigation.list', input: {} })).toMatchObject({ ok: true,
      output: expect.arrayContaining([expect.objectContaining({ id: 'campaigns' })]) });
    expect(await call({ capabilityId: 'navigation.open', input: { page: 'campaigns', item: 'absent' } })).toMatchObject({ ok: true,
      output: { ok: false, error: { code: 'unknown_item' } } });
    expect(currentRoute()).toBe('#appearance');
    expect(await call({ capabilityId: 'navigation.open', input: { page: 'campaigns', item: 'spring' } })).toMatchObject({ ok: true,
      output: { ok: true, page: 'campaigns', item: 'spring', selection: 'confirmed' } });
    expect(await call({ capabilityId: 'page.context', input: {} })).toMatchObject({ ok: true,
      output: { route: 'campaigns', selection: { id: 'spring' } } });
    expect(f.tool).not.toHaveBeenCalled();
  } finally { await f.dispose(); }
}, 20000);

it('respects reduced motion when revealing a published Studio control', async () => {
  const f = await composedAppearanceFixture();
  try {
    await f.startRun();
    const handle = 'sidebar-rail-toggle';
    const element = f.container.querySelector(`[data-agent-element="${handle}"]`);
    expect(await f.response({ invocationId: await f.invoke({ capabilityId: 'page.highlight', handle }) })).toMatchObject({ ok: true });
    expect(element?.classList.contains('agent-highlight')).toBe(false);
  } finally { await f.dispose(); }
}, 20000);

it('scrolls the actual Studio canvas when it is the desktop viewport', async () => {
  const f = await composedAppearanceFixture();
  try {
    await f.startRun();
    const canvas = f.container.querySelector<HTMLElement>('main')!;
    Object.defineProperties(canvas, { scrollHeight: { value: 1000 }, clientHeight: { value: 100 } });
    const invocationId = await f.invoke({ capabilityId: 'page.scroll', handle: '', input: { direction: 'down', amount: 'half' } });
    expect(await f.response({ invocationId })).toMatchObject({ ok: true, output: { scrolled: true } });
    expect(canvas.scrollTop).toBe(50);
  } finally { await f.dispose(); }
}, 20000);

async function openComposedRoute({ route, container }: { route: string; container: HTMLElement }) {
  await act(async () => { goToRoute({ route: '#' + route }); });
  await waitFor(() => expect(container.querySelector('main')?.dataset.agentPage).toBe(route.split('?')[0]));
}

function composedElement({ handle, container }: { handle: string; container: HTMLElement }) {
  return container.querySelector<HTMLElement>(`[data-agent-element="${handle}"]`)!;
}

it('uses frontend page calls to operate the sidebar', async () => {
  const f = await composedAppearanceFixture();
  const el = ({ handle }: { handle: string }) => composedElement({ handle, container: f.container });
  // jsdom ignores media queries. Apply the production desktop rail rule in this fixture.
  const css = document.createElement('style'); css.textContent = '[data-rail=true] .group-toggle { display:none }'; document.head.append(css);
  try {
    await f.startRun();
    expect(await f.call({ handle: 'sidebar-rail-toggle' })).toMatchObject({ ok: true });
    expect(f.scroll).toHaveBeenCalledWith(expect.objectContaining({ element: el({ handle: 'sidebar-rail-toggle' }) }));
    expect(f.container.querySelector('.shell')?.getAttribute('data-rail')).toBe('true'); expect(f.values.get('om.sidebar-rail.v1')).toBe('true');
    expect(await f.call({ handle: 'nav-system-toggle' })).toMatchObject({ ok: false });
    expect(await f.call({ handle: 'sidebar-rail-toggle' })).toMatchObject({ ok: true }); expect(f.values.get('om.sidebar-rail.v1')).toBe('false');
    for (const group of ['create', 'audience', 'insights', 'automate', 'marketplace', 'add-ons', 'system']) {
      const toggle = `nav-${group}-toggle`; const links = f.container.querySelector<HTMLElement>(`#nav-${group}`)!;
      expect(el({ handle: toggle }).dataset.agentRole).toBe('button');
      expect(await f.call({ handle: toggle })).toMatchObject({ ok: true }); expect(el({ handle: toggle }).getAttribute('aria-expanded')).toBe('false'); expect(links.hidden).toBe(true);
      expect(await f.call({ handle: toggle })).toMatchObject({ ok: true }); expect(links.hidden).toBe(false);
    }
    expect(f.tool).not.toHaveBeenCalled(); expect(f.mediaWrite).not.toHaveBeenCalled();
  } finally { css.remove(); sessionStorage.clear(); await f.dispose(); }
}, 20000);

it('uses frontend page calls to switch mounted tabs', async () => {
  const f = await composedAppearanceFixture();
  const el = ({ handle }: { handle: string }) => composedElement({ handle, container: f.container });
  try {
    await f.startRun();
    await openComposedRoute({ route: 'media-library?tab=library', container: f.container });
    await screen.findByRole('tab', { name: 'Trash' });
    for (const [tab, label] of [['trash', 'Trash'], ['library', 'Library']]) {
      const handle = `media-library-tab-${tab}`;
      const button = el({ handle });
      const panel = el({ handle: `media-library-panel-${tab}` });
      expect([button.dataset.agentRole, button.dataset.agentLabel]).toEqual(['button', label]);
      expect([panel.dataset.agentRole, panel.dataset.agentLabel, panel.getAttribute('aria-labelledby')]).toEqual(['region', label, button.id]);
      expect(await f.call({ handle })).toMatchObject({ ok: true });
      expect(el({ handle }).getAttribute('aria-selected')).toBe('true'); expect(currentRoute()).toBe(`#media-library?tab=${tab}`);
    }
    await openComposedRoute({ route: 'settings?tab=allowance', container: f.container });
    await screen.findByRole('tab', { name: 'Developer' });
    f.scroll.mockClear();
    expect(await f.call({ capabilityId: 'page.find_elements', input: { query: 'settings-developer' } })).toMatchObject({ ok: true, output: { elements: [] } });
    for (const capabilityId of ['page.highlight', 'page.scroll_to']) expect(await f.call({ handle: 'events-refresh', capabilityId })).toMatchObject({ ok: false });
    expect(f.scroll).not.toHaveBeenCalled(); expect(el({ handle: 'events-refresh' }).classList.contains('agent-highlight')).toBe(false);
    expect(await f.call({ handle: 'settings-tab-developer' })).toMatchObject({ ok: true });
    expect(await f.call({ capabilityId: 'page.find_elements', input: { query: 'events-refresh' } })).toMatchObject({ ok: true, output: { elements: [expect.objectContaining({ handle: 'events-refresh' })] } });
    expect(await f.call({ handle: 'events-refresh', capabilityId: 'page.highlight' })).toMatchObject({ ok: true });
    expect(await f.call({ handle: 'settings-tab-allowance' })).toMatchObject({ ok: true });
    for (const handle of ['settings-panel-allowance', 'unknown-tab', 'addons-agent-plugins-tab-advanced']) expect(await f.call({ handle })).toMatchObject({ ok: false });
    expect(f.tool).not.toHaveBeenCalled(); expect(f.mediaWrite).not.toHaveBeenCalled();
    await openComposedRoute({ route: '/addons/agent-plugins?tab=installed', container: f.container });
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Search add-ons' }), { target: { value: 'preserved' } });
    await screen.findByRole('tab', { name: 'Advanced' });
    expect(await f.call({ handle: 'addons-agent-plugins-tab-advanced' })).toMatchObject({ ok: true }); expect(currentRoute()).toBe('#/addons/agent-plugins?tab=advanced');
    expect(await f.call({ handle: 'addons-agent-plugins-tab-installed' })).toMatchObject({ ok: true });
    expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search add-ons' }).value).toBe('preserved');
  } finally { await f.dispose(); }
}, 20000);

it('publishes the complete mounted tab inventory for each Studio page', async () => {
  const f = await composedAppearanceFixture();
  try {
    for (const route of ['creative', 'media-library', 'measure', 'settings', 'activity', '/addons/plugins', '/addons/skills', '/addons/agent-plugins', '/marketplace/plugins', '/marketplace/creators', '/marketplace/sponsorships', '/marketplace/freelancers']) {
      await openComposedRoute({ route, container: f.container });
      const prefix = route.replace(/^\//, '').replaceAll('/', '-') + '-tab-';
      const handles = pageTabWriteHandles.filter(handle => handle.startsWith(prefix));
      // This host has no chart renderer or budget alerts, so Settings leaves both tabs out.
      const absent = ['settings-tab-chart-renderer', 'settings-tab-budget-alerts'];
      const shown = handles.filter(handle => !absent.includes(handle));
      await waitFor(() => expect(screen.getAllByRole('tab').map(tab => tab.getAttribute('data-agent-element')).sort()).toEqual(shown.sort()));
    }
  } finally { await f.dispose(); }
}, 20000);

/** Assert rendered backdrop, panel, text and swatch values, normalizing colours via CSSOM.
 * Registry-to-stylesheet consistency is covered in appearance.test.ts.
 */
function expectThemePreview(required: { container: HTMLElement; theme: (typeof THEMES)[number]; scheme: "light" | "dark"; accent: keyof typeof ACCENTS }) {
  const preview = required.container.querySelector<HTMLElement>(`[data-theme-preview="${required.theme.id}"]`)!;
  const panel = preview.firstElementChild as HTMLElement; const dot = panel.lastElementChild as HTMLElement;
  const sample = required.theme.preview[required.scheme]; const expected = document.createElement("span");
  expected.style.background = sample.bg; expect(expected.style.background).not.toBe(""); expect(preview.style.background).toBe(expected.style.background);
  expected.style.background = sample.panel; expect(panel.style.background).toBe(expected.style.background);
  expected.style.color = sample.text; expect(getComputedStyle(panel).color).toBe(expected.style.color);
  expected.style.background = ACCENTS[required.accent].swatch[required.scheme] ?? sample.accent;
  expect(getComputedStyle(dot).backgroundColor).toBe(expected.style.background);
}

it("executes every composed theme/accent page handle and renders its actual preview colours", async () => {
  const f = await composedAppearanceFixture();
  try {
    await f.startRun();
    // Begin away from Modern so each theme click changes the native checked state.
    const initial = await f.invoke({ handle: "appearance-theme-glass" });
    expect(await f.response({ invocationId: initial })).toMatchObject({ ok: true });
    for (const theme of THEMES) {
      const themeAction = await f.invoke({ handle: "appearance-theme-" + theme.id });
      expect(await f.response({ invocationId: themeAction })).toMatchObject({ ok: true });
      expect(f.root.getAttribute("data-admin-theme")).toBe(theme.id); expect(f.values.get("om.admin-theme.v1")).toBe(theme.id);
      expect((screen.getByRole("radio", { name: theme.label }) as HTMLInputElement).checked).toBe(true);
      for (const [accent, attribute] of [[ACCENTS.green, 'green'], [ACCENTS.blue, 'blue'], [ACCENTS.default, null], [ACCENTS.violet, 'violet']] as const) {
        const accentAction = await f.invoke({ handle: "appearance-accent-" + accent.id });
        expect(await f.response({ invocationId: accentAction })).toMatchObject({ ok: true });
        expect(f.root.getAttribute("data-accent")).toBe(attribute);
        expect(JSON.parse(f.values.get("om.admin-accents.v1")!)[theme.id]).toBe(accent.id);
        expectThemePreview({ container: f.container, theme, scheme: "light", accent: accent.id });
      }
    }
    const scheme = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Appearance' });
    expect(scheme.labels?.[0]?.getAttribute('data-jini-part')).toBe('kit.field-label');
    const schemeAction = await f.invoke({ handle: "appearance-mode", option: "dark" });
    expect(await f.response({ invocationId: schemeAction })).toMatchObject({ ok: true });
    expect(scheme.value).toBe('dark');
    expect(f.values.get('om.appearance.v1')).toBe('dark');
    for (const theme of THEMES) expectThemePreview({ container: f.container, theme, scheme: "dark", accent: "violet" });
    const saved = [...f.values]; const writes = f.storage.setItem.mock.calls.length;
    f.now.mockReturnValue(301001); // Dispatch rechecks expiry even before the scheduled timer fires.
    for (const handle of ["appearance-theme-modernist", "appearance-accent-blue"]) {
      const denied = await f.invoke({ handle });
      expect(await f.response({ invocationId: denied })).toMatchObject({ ok: false, message: expect.stringContaining("No live run") });
    }
    expect(f.root.getAttribute("data-admin-theme")).toBe("glass"); expect(f.root.getAttribute("data-accent")).toBe("violet");
    expect([...f.values]).toEqual(saved); expect(f.storage.setItem).toHaveBeenCalledTimes(writes);
    for (const theme of THEMES) expectThemePreview({ container: f.container, theme, scheme: "dark", accent: "violet" });
  } finally { await f.dispose(); }
}, 30000); // Renders every theme × accent preview; ~4–5 s locally exceeds the 5 s default under full-suite load.

it("denies composed theme/accent page actions without a live run and preserves the previews", async () => {
  const f = await composedAppearanceFixture();
  try {
    await f.invoke({ handle: "appearance-theme-glass" }); await f.invoke({ handle: "appearance-accent-blue" });
    expect(f.responses).toEqual([]);
    const appearanceKeys = ["om.appearance.v1", "om.admin-theme.v1", "om.admin-accents.v1"];
    expect(f.storage.setItem.mock.calls.filter(([key]) => appearanceKeys.includes(key))).toEqual([]);
    expect(f.root.getAttribute("data-admin-theme")).toBe("modernist"); expect(f.root.hasAttribute("data-accent")).toBe(false);
    for (const theme of THEMES) expectThemePreview({ container: f.container, theme, scheme: "light", accent: "default" });
  } finally { await f.dispose(); }
});

it.each(["click", "Enter"])("opens the assistant via %s, keeps the FAB available to close and returns focus on Escape", async (activation) => {
  mountShellStyles();
  const host = testStudio();
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    await screen.findByRole("heading", { name: "What do you want to do?", level: 2 });
    const fab = screen.getByRole("button", { name: "Open assistant" });
    expect(fab.querySelector("svg")).not.toBeNull();
    expect(fab.getAttribute("aria-expanded")).toBe("false");
    expect(getComputedStyle(fab).display).not.toBe("none");
    expect(screen.queryByRole("complementary", { name: "Assistant" })).toBeNull();
    if (activation === "click") {
      await user.click(fab);
    } else {
      fab.focus();
      await user.keyboard("{Enter}");
    }
    const panel = screen.getByRole("complementary", { name: "Assistant" });
    expect(document.activeElement).toBe(panel);
    expect(fab.getAttribute("aria-expanded")).toBe("true");
    expect(getComputedStyle(panel).display).not.toBe("none");
    expect(getComputedStyle(fab).display).not.toBe("none");
    expect(screen.queryByRole("button", { name: "Assistant" })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(fab);
    expect(fab.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: "Open assistant" })).toBe(fab);
    expect(getComputedStyle(fab).display).not.toBe("none");
    expect(screen.queryByRole("complementary", { name: "Assistant" })).toBeNull();
    expect(getComputedStyle(panel).display).toBe("none");
  } finally { host.dispose(); }
}, 20000); // Same full-stylesheet lookups as the next test: 3 s on a fast CI machine, 5.5 s on a slow one.

it("applies sidebar, dock and FAB placement rules to the rendered shell", async () => {
  mountShellStyles();
  const host = testStudio();
  try {
    const user = userEvent.setup(); const view = render(createElement(Shell, host.props));
    const shell = view.container.firstElementChild!;
    const sidebar = screen.getByRole("navigation", { name: "Features" });
    const canvas = screen.getByRole("main", { name: "Workspace canvas" }).querySelector(".canvas-content")!;
    const fab = screen.getByRole("button", { name: "Open assistant" });
    expect(getComputedStyle(shell).display).toBe("grid");
    expect(getComputedStyle(shell).gridTemplateColumns).toContain("var(--jini-dock-width,0px)");
    // The layered document overflow and heading outline are checked in host-base.browser.test.ts.
    expect(getComputedStyle(canvas.parentElement!).overflowY).toBe("auto");
    expect(getComputedStyle(shell).getPropertyValue("--jini-dock-width")).toBe("");
    expect(getComputedStyle(sidebar).gridColumn).toBe("1");
    expect(getComputedStyle(sidebar).gridRow).toBe("1 / 3");
    expect(getComputedStyle(sidebar.firstElementChild!).position).toBe("sticky");
    // The assistant toggle sits in the top bar, in normal flow, not floating over the page.
    expect(fab.closest(".topbar")).not.toBeNull();
    // jsdom leaves the shorthand's custom properties unresolved.
    const stylesheet = document.querySelector<HTMLStyleElement>("style[data-shell-fixture]")!.sheet!;
    const canvasRule = Array.from(stylesheet.cssRules).find(rule => 'selectorText' in rule && rule.selectorText === ".canvas-content") as CSSStyleRule | undefined;
    expect(canvasRule?.style.getPropertyValue("padding")).toBe("var(--jini-space-6) var(--jini-space-gutter) calc(var(--jini-space-8) * 3)");
    expect(getComputedStyle(canvas).getPropertyValue("--jini-space-gutter")).toBe("40px");
    await user.click(screen.getByRole("link", { name: "Campaigns" }));
    const heading = screen.getByRole("heading", { name: "Campaigns", level: 1 });
    expect(document.activeElement).toBe(heading);
    await user.click(fab);
    expect(getComputedStyle(shell).getPropertyValue("--jini-dock-width")).toBe("380px");
    expect(getComputedStyle(screen.getByRole("complementary", { name: "Assistant" })).position).toBe("fixed");
    await user.click(screen.getByRole("button", { name: "Close assistant" }));
    expect(getComputedStyle(shell).getPropertyValue("--jini-dock-width")).toBe("");
    expect(screen.getByRole("button", { name: "Open assistant" })).toBe(fab);
  } finally { host.dispose(); }
}, 20000); // Style lookups over the full stylesheet take 3–6 s, depending on the CI machine.

it("collapses each group with the keyboard, keeps Media navigable and leaves unfinished pages out", async () => {
  const host = testStudio();
  try {
    const user = userEvent.setup(); render(createElement(Shell, host.props));
    const group = screen.getByRole("button", { name: "CREATE" });
    group.focus(); await user.keyboard("{Enter}");
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("link", { name: "Media" })).toBeNull();
    expect(screen.getByRole("link", { name: "Dashboard" }).getAttribute("href")).toBe("#workspaces");
    await user.keyboard(" "); expect(group.getAttribute("aria-expanded")).toBe("true");
    for (const name of ["Creative", "Measure", "Activity", "Browser", "VidCut"]) expect(screen.queryByRole("link", { name })).toBeNull();
    expect(screen.queryByRole("button", { name: "MARKETPLACE" })).toBeNull();
    const media = screen.getByRole("link", { name: "Media" });
    expect(media.querySelector("svg")?.getAttribute("stroke-width")).toBe("1.75");
    media.focus(); await user.keyboard("{Enter}");
    expect(host.route()).toBe("media-library"); expect(media.getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Media", level: 1 }));
    for (const label of ["ADD-ONS", "SYSTEM"]) {
      const button = screen.getByRole("button", { name: label });
      await user.click(button); expect(button.getAttribute("aria-expanded")).toBe("false");
      await user.click(button); expect(button.getAttribute("aria-expanded")).toBe("true");
    }
  } finally { host.dispose(); }
});

it("remembers the icon rail and retains assistant draft while navigating", async () => {
  const host = testStudio(); const values = new Map<string, string>([["om.sidebar-rail.v1", "true"]]);
  const storage: Pick<Storage, 'getItem' | 'setItem'> = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const props = { ...host.props, appearance: { root: null, storage } };
  try {
    const user = userEvent.setup(); const view = render(createElement(Shell, props));
    expect(screen.getByRole("button", { name: "Expand sidebar" }).getAttribute("aria-expanded")).toBe("false");
    await user.click(screen.getByRole("button", { name: "Expand sidebar" }));
    expect(values.get("om.sidebar-rail.v1")).toBe("false");
    view.unmount(); render(createElement(Shell, props));
    expect(screen.getByRole("button", { name: "Collapse sidebar" })).toBeDefined();
    await screen.findByText("Local sandbox · preview");
    const fab = screen.getByRole("button", { name: "Open assistant" });
    await user.click(fab);
    fireEvent.change(screen.getByPlaceholderText("Ask the assistant to do something…"), { target: { value: "Keep this draft" } });
    await user.click(screen.getByRole("link", { name: "Campaigns" }));
    expect((screen.getByPlaceholderText("Ask the assistant to do something…") as HTMLTextAreaElement).value).toBe("Keep this draft");
    expect(screen.getByRole("complementary", { name: "Assistant" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Assistant" })).toBeNull();
    expect(fab).toHaveProperty('hidden', false);
  } finally { host.dispose(); }
});

it("keeps the rail usable when storage reads and writes fail", async () => {
  const host = testStudio();
  const storage = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("quota"); } };
  try {
    const user = userEvent.setup(); render(createElement(Shell, { ...host.props, appearance: { root: null, storage } }));
    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeDefined();
  } finally { host.dispose(); }
});

it("blank-space decisions exclude controls, drags, selections and non-primary clicks", () => {
  const nav = document.createElement("nav"); const span = document.createElement("span"); nav.append(span);
  const event = { target: span, button: 0, defaultPrevented: false };
  const input = { event, nav, selectingText: false, dragged: false };
  expect(isEmptySidebarClick(input)).toBe(true);
  expect(isEmptySidebarClick({ ...input, selectingText: true })).toBe(false);
  expect(isEmptySidebarClick({ ...input, dragged: true })).toBe(false);
  expect(isEmptySidebarClick({ ...input, event: { ...event, button: 1 } })).toBe(false);
  expect(isEmptySidebarClick({ ...input, event: { ...event, defaultPrevented: true } })).toBe(false);
  expect(isEmptySidebarClick({ ...input, event: { ...event, target: null } })).toBe(false);
  expect(isEmptySidebarClick({ ...input, event: { ...event, target: document.createTextNode("text") } })).toBe(false);
  expect(isEmptySidebarClick({ ...input, event: { ...event, target: document.createElement("div") } })).toBe(false);
  for (const tag of ["a", "button", "input", "select", "textarea", "summary", "label"]) {
    const control = document.createElement(tag); const child = document.createElement("span"); control.append(child); nav.append(control);
    expect(isEmptySidebarClick({ ...input, event: { ...event, target: child } })).toBe(false);
  }
  span.setAttribute("tabindex", "0"); expect(isEmptySidebarClick(input)).toBe(false);
});

it("binds guarded blank clicks at every width and removes both listeners on disposal", () => {
  const nav = document.createElement("nav"); nav.id = "blank-sidebar-fixture"; document.body.append(nav);
  const toggleRail = vi.fn(); let desktop = true;
  const stop = bindSidebarEmptyClickToggle({ doc: document, navId: nav.id, matchMedia: () => ({ matches: desktop }), toggleRail });
  const press = () => nav.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 10, clientY: 10 }));
  const click = ({ x = 10 }: { x?: number } = {}) => nav.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: 10 }));
  try {
    click(); expect(toggleRail).not.toHaveBeenCalled(); // No pointer press (e.g. keyboard/synthetic click).
    press(); click(); expect(toggleRail).toHaveBeenCalledTimes(1);
    press(); click({ x: 15 }); expect(toggleRail).toHaveBeenCalledTimes(1);
    desktop = false; press(); click(); expect(toggleRail).toHaveBeenCalledTimes(2); // Narrow windows keep the rail and toggle too (owner 2026-12-10).
    desktop = true; click(); expect(toggleRail).toHaveBeenCalledTimes(2); // Previous press cannot leak.
    stop(); press(); click(); expect(toggleRail).toHaveBeenCalledTimes(2);
  } finally { stop(); nav.remove(); }
});

it("does not collapse while selecting sidebar text and tolerates absent host capabilities", () => {
  const nav = document.createElement("nav"); nav.id = "selection-sidebar-fixture"; nav.textContent = "Workspace text"; document.body.append(nav);
  const toggleRail = vi.fn();
  const stop = bindSidebarEmptyClickToggle({ doc: document, navId: nav.id, matchMedia: () => ({ matches: true }), toggleRail });
  const range = document.createRange(); range.selectNodeContents(nav);
  try {
    document.getSelection()?.removeAllRanges(); document.getSelection()?.addRange(range);
    nav.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    nav.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(toggleRail).not.toHaveBeenCalled();
    bindSidebarEmptyClickToggle({ navId: nav.id, toggleRail })();
    bindSidebarEmptyClickToggle({ doc: document, navId: "missing", matchMedia: () => ({ matches: true }), toggleRail })();
    bindSidebarEmptyClickToggle({ doc: document, navId: nav.id, toggleRail })();
  } finally { document.getSelection()?.removeAllRanges(); stop(); nav.remove(); }
});

it("opens the full-page assistant from the collapsed sidebar and hides the dock", async () => {
  const host = testStudio();
  try {
    const user = userEvent.setup();
    const view = render(createElement(Shell, host.props));
    const canvas = screen.getByRole("main", { name: "Workspace canvas" });
    await user.click(screen.getByRole("button", { name: "Open assistant" }));
    const assistant = screen.getByRole("complementary", { name: "Assistant" });
    fireEvent.change(within(assistant).getByRole("textbox"), { target: { value: "Keep this draft" } });
    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    await user.click(screen.getByRole("link", { name: "Chat" }));
    expect(host.route()).toBe("/chat");
    expect(within(canvas).getByRole("complementary", { name: "Assistant" })).toBe(assistant);
    expect(within(assistant).getByRole("textbox")).toHaveProperty("value", "Keep this draft");
    expect(view.container.querySelector(".chat-panel")).toBeNull();
    expect(view.container.firstElementChild?.getAttribute("data-chat-open")).toBe("false");
    expect(screen.queryByRole("button", { name: /^(Open|Close) assistant$/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeDefined();
  } finally { host.dispose(); }
});

it('opens on the page in a narrow window, with the assistant one press away', async () => {
  const host = testStudio();
  window.sessionStorage.setItem('om.chat-dock.v1', 'true'); // Left open at a wider size before the reload.
  const matchMedia = (query: string) => Object.assign(new EventTarget(), { matches: query === '(max-width: 900px)' }) as unknown as MediaQueryList;
  try {
    const user = userEvent.setup();
    render(createElement(Shell, { ...host.props, appearance: { root: null, storage: window.localStorage, matchMedia } }));
    await screen.findByText('Local sandbox · preview');
    expect(screen.queryByRole('complementary', { name: 'Assistant' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open assistant' }));
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBeDefined();
  } finally { host.dispose(); }
});

// B12: opening Playground reopened an assistant the person had closed, and it stayed open on every later page.
it('leaves a closed assistant closed when Playground opens', async () => {
  const host = testStudio();
  try {
    const user = userEvent.setup();
    const view = render(createElement(Shell, host.props));
    await user.click(screen.getByRole('link', { name: 'Playground' }));
    expect(host.route()).toBe('playground');
    expect(view.container.firstElementChild?.getAttribute('data-chat-open')).toBe('false');
  } finally { host.dispose(); }
});

it('docks the same conversation when the full-page assistant navigates away', async () => {
  const host = testStudio();
  try {
    render(createElement(Shell, host.props));
    const user = userEvent.setup();
    await user.click(screen.getByRole('link', { name: 'Chat' }));
    const assistant = screen.getByRole('complementary', { name: 'Assistant' });
    fireEvent.change(within(assistant).getByRole('textbox'), { target: { value: 'A draft while navigating' } });
    await act(async () => host.props.navigation.select({ target: 'campaigns' }));
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBe(assistant);
    expect(within(assistant).getByRole('textbox')).toHaveProperty('value', 'A draft while navigating');
    expect(assistant.classList.contains('chat-panel')).toBe(true);
  } finally { host.dispose(); }
});

it('resets the workspace scroll position when changing pages', async () => {
  const host = testStudio();
  try {
    render(createElement(Shell, host.props));
    const canvas = screen.getByRole('main', { name: 'Workspace canvas' });
    canvas.scrollTop = 193;
    await act(async () => host.props.navigation.select({ target: 'campaigns' }));
    expect(canvas.scrollTop).toBe(0);
  } finally { host.dispose(); }
});

it('shows the chart renderer preference in its own Settings tab', async () => {
  const host = testStudio();
  const charts = { revision: 0, host: { runtime: host.props.runtime,
    async readInventory() { return { ok: true as const, value: { providers: [] } }; },
    async importModule() { throw new Error('No chart providers in the fixture.'); },
    async loadStylesheet() { throw new Error('No chart stylesheets in the fixture.'); },
  } };
  try {
    render(createElement(Shell, { ...host.props, charts }));
    await act(async () => host.props.navigation.select({ target: 'settings' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Chart renderer' }));
    const panel = screen.getByRole('tabpanel', { name: 'Chart renderer' });
    expect(within(panel).getByRole('combobox', { name: 'Chart renderer' })).toBeTruthy();
    await act(async () => host.props.navigation.select({ target: 'appearance' }));
    expect(screen.queryByRole('combobox', { name: 'Chart renderer' })).toBeNull();
  } finally { host.dispose(); }
});

it("shows the three primary destinations and keeps Playground in System", () => {
  const host = testStudio();
  try {
    render(createElement(Shell, host.props));
    const primary = screen.getByRole("link", { name: "Dashboard" }).closest("[data-dashboard-navigation]");
    expect(primary?.querySelectorAll("a")).toHaveLength(4);
    for (const name of ["Dashboard", "AI Agents", "Chat", "Playground"]) {
      expect(screen.getByRole("link", { name }).closest("[data-dashboard-navigation]")).toBe(primary);
    }
  } finally { host.dispose(); }
});

it('opens each dedicated settings page from the assistant and marks its sidebar link current', async () => {
  const f = await composedAppearanceFixture();
  try {
    await f.startRun();
    for (const [page, label] of [['/settings/forms', 'Forms'], ['/settings/brand', 'Brand'], ['/settings/messaging', 'Messaging']]) {
      const invocationId = await f.invoke({ handle: '', capabilityId: 'navigation.open', input: { page } });
      expect(await f.response({ invocationId })).toMatchObject({ ok: true, output: { ok: true, page } });
      expect(screen.getByRole('heading', { level: 1, name: label }).textContent).toBe(label);
      expect(screen.getByRole('link', { name: label }).getAttribute('aria-current')).toBe('page');
    }
  } finally { await f.dispose(); }
}, 20000);

it('keeps process memory diagnostics out of the settings menu when sampling is unavailable', () => {
  const host = testStudio();
  try {
    host.props.api.memory = async () => ({ ok: false, error: { code: 'unavailable', message: 'Unavailable', retryable: false } });
    render(createElement(Shell, host.props));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(within(screen.getByRole('menu')).queryByText('Memory use')).toBeNull();
  } finally { host.dispose(); }
});

it('retries both failed sender reads once when messaging settings reconnect quietly', async () => {
  const host = testStudio();
  try {
    const fixture = await host.props.api.snapshot({});
    if (!fixture.ok) throw new Error('Expected snapshot fixture');
    const failure = { ok: false as const, error: { code: 'unavailable' as const, message: 'Unavailable', retryable: true } };
    const addons = host.props.api.addons!;
    const mailProviderSettings = vi.fn(addons.mailProviderSettings).mockResolvedValueOnce(failure);
    const senders = vi.fn(async () => ({ ok: true as const, value: { status: 'completed' as const, output: { items: [] } } }) as Awaited<ReturnType<NonNullable<typeof host.props.api.tool>>>).mockResolvedValueOnce(failure);
    const api: typeof host.props.api = { ...host.props.api, addons: { ...addons, mailProviderSettings },
      tool: input => input.call.name === 'om_message_connections' ? senders() : host.props.api.tool!(input),
      snapshot: async () => ({ ok: true, value: { ...fixture.value, mode: 'connected' } }) };
    const props = { ...host.props, api, online: true };
    const view = render(createElement(Shell, { ...props, quietReconnectVersion: 0 }));
    act(() => props.navigation.select({ target: '/settings/messaging' }));
    await screen.findByText('Could not load the mail provider.');
    await screen.findByText('Could not load SMS and WhatsApp senders.');
    view.rerender(createElement(Shell, { ...props, quietReconnectVersion: 1 }));
    await waitFor(() => expect(mailProviderSettings).toHaveBeenCalledTimes(2));
    await screen.findByText('No SMS or WhatsApp senders are connected.');
    expect(senders).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Could not load the mail provider.')).toBeNull();
  } finally { host.dispose(); }
});

it("remembers collapsed sidebar groups and reveals a newly selected page", () => {
  const host = testStudio();
  const values = new Map<string, string>();
  const storage: Pick<Storage, "getItem" | "setItem"> = { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
  const props = { ...host.props, appearance: { root: null, storage } };
  const group = ({ name }: { name: string }) => screen.getByRole("button", { name });
  try {
    const first = render(createElement(Shell, props));
    fireEvent.click(group({ name: "CREATE" }));
    fireEvent.click(group({ name: "OFFICE" }));
    first.unmount();
    const second = render(createElement(Shell, props));
    expect(group({ name: "CREATE" }).getAttribute("aria-expanded")).toBe("false");
    expect(group({ name: "OFFICE" }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(group({ name: "OFFICE" }));
    second.unmount();
    render(createElement(Shell, props));
    expect(group({ name: "OFFICE" }).getAttribute("aria-expanded")).toBe("true");
    act(() => host.props.navigation.select({ target: "creative" }));
    expect(group({ name: "CREATE" }).getAttribute("aria-expanded")).toBe("true");
  } finally { host.dispose(); }
});
