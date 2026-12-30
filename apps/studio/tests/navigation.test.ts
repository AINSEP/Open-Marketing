/** @vitest-environment jsdom */
import { it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatFab } from "@jini-ai/admin/shell/components/ChatFab/ChatFab";
import { createNavigationController } from "../src/features/navigate/index.js";
import type { BrowserRoutePort } from "../src/features/navigate/index.js";
import { parseStudioSnapshot } from "../src/shared/api/index.js";
import { sampleSnapshot } from "../src/shared/api/sample-data.js";
import { navigationGroups, ROUTES } from "../src/shared/navigation/index.js";
import { testRuntime } from "./support/runtime.js";
import { currentRoute, installCleanRoutes, routeUrl } from '../src/shared/ui/route-location.js';

it("structured navigation completes after render and replay does not write twice", async () => {
  const timer = testRuntime(); const paths: string[] = [];
  const browser: BrowserRoutePort = { read() { return "workspaces"; }, write(input) { paths.push(input.target); return { ok: true, value: input.target }; }, listen() { return () => {}; } };
  const route = createNavigationController({ browser, timers: timer.runtime.timers, timeoutMs: 5000 });
  const action = { kind: "navigate", actionId: "nav-1", target: "campaigns" };
  const pending = route.apply({ input: action });
  expect(route.getSnapshot()).toBe("campaigns");
  let settled = false; void pending.then(() => { settled = true; }); await Promise.resolve(); expect(settled).toBe(false);
  route.rendered({ target: "creative" }); await Promise.resolve(); expect(settled).toBe(false);
  route.rendered({ target: "campaigns" });
  expect(await pending).toEqual({ status: "completed", actionId: "nav-1", target: "campaigns" });
  expect(await route.apply({ input: action })).toEqual({ status: "completed", actionId: "nav-1", target: "campaigns" });
  expect(paths).toEqual(["campaigns"]); route.dispose(); expect(timer.pending()).toBe(0);
});
it("no browser, unsupported route, timeout, and detach never claim completion", async () => {
  const timer = testRuntime(); const noBrowser = createNavigationController({ browser: null, timers: timer.runtime.timers, timeoutMs: 5000 });
  const action = { kind: "navigate", actionId: "nav-2", target: "campaigns" };
  expect(await noBrowser.apply({ input: action })).toMatchObject({ status: "failed", error: { code: "unavailable" } });
  expect(await noBrowser.apply({ input: { ...action, target: "https://example.com" } })).toMatchObject({ status: "failed", error: { code: "invalid_input" } });
  const browser: BrowserRoutePort = { read() { return "workspaces"; }, write(input) { return { ok: true, value: input.target }; }, listen() { return () => {}; } };
  const route = createNavigationController({ browser, timers: timer.runtime.timers, timeoutMs: 5000 });
  const pending = route.apply({ input: action }); timer.advance({ ms: 5000 });
  expect(await pending).toMatchObject({ status: "failed", error: { message: "Browser did not acknowledge navigation before timeout" } });
  const detached = route.apply({ input: { ...action, actionId: "nav-detach" } }); route.dispose();
  expect(await detached).toMatchObject({ status: "failed", error: { code: "unavailable" } }); noBrowser.dispose();
});
it("a changed target with the same action ID is rejected and a superseded action fails honestly", async () => {
  const timer = testRuntime(); const browser: BrowserRoutePort = { read() { return "workspaces"; }, write(input) { return { ok: true, value: input.target }; }, listen() { return () => {}; } };
  const route = createNavigationController({ browser, timers: timer.runtime.timers, timeoutMs: 5000 });
  const first = route.apply({ input: { kind: "navigate", actionId: "first", target: "campaigns" } });
  expect(await route.apply({ input: { kind: "navigate", actionId: "first", target: "settings" } })).toMatchObject({ status: "failed", error: { code: "conflict" } });
  const second = route.apply({ input: { kind: "navigate", actionId: "second", target: "creative" } });
  expect(await first).toMatchObject({ status: "failed", error: { code: "conflict" } });
  route.rendered({ target: "creative" }); expect(await second).toEqual({ status: "completed", actionId: "second", target: "creative" }); route.dispose();
});

const addonEntries = [
  { kind: 'admin', id: '/addons/plugins' },
  { kind: 'admin', id: '/addons/agent-plugins' },
  { kind: 'admin', id: '/addons/skills' },
] as const;

it("lists only the contributed admin links and keeps host navigation intact", () => {
  const snapshot = sampleSnapshot({ clock: testRuntime().runtime.clock });
  const contributions = addonEntries.filter(entry => entry.id !== '/addons/agent-plugins');
  const parsed = parseStudioSnapshot({ input: { ...snapshot, contributions } });
  expect(parsed).toMatchObject({ ok: true, value: { contributions } });
  if (!parsed.ok) return;
  const groups = navigationGroups({ contributions: parsed.value.contributions ?? [] });
  expect(groups.find(group => group.label === 'ADD-ONS')?.targets).toEqual(['/addons/plugins', '/addons/skills', '/connect']);
  expect(groups.find(group => group.label === 'SYSTEM')?.targets).toEqual(['settings', 'appearance', 'observability']);
  const legacy = { ...snapshot, contributions: undefined };
  expect(parseStudioSnapshot({ input: legacy })).toMatchObject({ ok: true, value: { contributions: [] } });
  const explicitEmpty = parseStudioSnapshot({ input: { ...snapshot, contributions: [] } });
  expect(explicitEmpty).toMatchObject({ ok: true, value: { contributions: [] } });
  expect(navigationGroups({ contributions: [] }).find(group => group.label === 'ADD-ONS')?.targets).toEqual(['/connect']);
  expect(parseStudioSnapshot({ input: { ...snapshot, contributions: [addonEntries[0], addonEntries[0]] } }).ok).toBe(false);
});

it("keeps Dashboard, Chat and AI Agents above grouped destinations with distinct icons", async () => {
  const { NAV_TOP, NAV_GROUPS, ROUTES, NAV_ICONS } = await import("../src/shared/navigation/index.js");
  expect(NAV_GROUPS.map(group => group.label)).toEqual(["CREATE", "AUDIENCE", "OFFICE", "INSIGHTS", "AUTOMATE", "MARKETPLACE", "ADD-ONS", "SYSTEM"]);
  const targets = [...NAV_TOP, ...navigationGroups({ contributions: addonEntries }).flatMap(group => group.targets)];
  expect(targets).toEqual(["workspaces", "/ai-agents", "/chat", "playground", "creative", "media-library", "/vidcut", "campaigns", "/calendar", "/settings/brand",
    "/audience", "/inbox", "/settings/forms", "/settings/messaging", "/docs", "/slides", "/spreadsheets", "/pdf", "/notes", "measure", "/reports", "activity", "/automations", "browser",
    "/marketplace/creators", "/marketplace/sponsorships", "/marketplace/freelancers", "/marketplace/plugins",
    "/addons/plugins", "/addons/agent-plugins", "/addons/skills", "/connect", "settings", "appearance", "observability"]);
  expect(new Set(targets).size).toBe(targets.length);
  expect(new Set(targets.map(target => ROUTES[target].icon)).size).toBe(targets.length);
  expect(NAV_ICONS.assistant).toContain('<path d="M12 8V4H8" />');
  expect(NAV_ICONS.assistant).toContain('<rect width="16" height="12" x="4" y="8" rx="2" />');
  expect(ROUTES['/addons/agent-plugins'].icon).toContain('<rect x="14" y="2" width="8" height="8" rx="1" />');
  expect(new Set(Object.values(NAV_ICONS)).size).toBe(Object.keys(NAV_ICONS).length);
  for (const icon of Object.values(NAV_ICONS)) {
    expect(icon).toMatch(/<(?:path|rect|circle|line|polyline|polygon)\b/);
    expect(icon).not.toMatch(/<script|<use|href=|\bon\w+=/);
  }
});

it('publishes the Jini FAB as the assistant dock toggle', () => {
  const html = renderToStaticMarkup(createElement(ChatFab, {
    open: false, avoidBottomPx: 0, avoidRightPx: 0, positionStorageKey: 'fixture-fab', agentHandle: 'chat-dock-toggle',
    onToggle() {},
    useFab: () => ({ style: { right: 20, bottom: 20 }, onPointerDown() {}, consumeDragFlag: () => false, isDragging: false }),
  }));
  expect(html).toContain('aria-label="Open assistant"');
  expect(html).toContain('data-agent-element="chat-dock-toggle"');
  expect(html).toContain('aria-expanded="false"');
});

it('captures initial and committed screen views, ignoring stale/duplicate acknowledgements and diagnostic failures', async () => {
  const { runtime } = testRuntime(); const track = vi.fn();
  const route = createNavigationController({ browser: null, timers: runtime.timers, timeoutMs: 5000, track });
  route.rendered({ target: 'workspaces' }); route.rendered({ target: 'workspaces' }); route.select({ target: 'campaigns' });
  route.rendered({ target: 'workspaces' }); expect(track.mock.calls).toEqual([[{ name: 'screen.viewed' }, { properties: { screen: 'workspaces' } }]]);
  route.rendered({ target: 'campaigns' }); route.rendered({ target: 'campaigns' });
  expect(track.mock.calls).toEqual([[{ name: 'screen.viewed' }, { properties: { screen: 'workspaces' } }], [{ name: 'screen.viewed' }, { properties: { screen: 'campaigns' } }]]);
  track.mockImplementation(() => { throw new Error('capture'); }); route.select({ target: 'creative' });
  expect(() => route.rendered({ target: 'creative' })).not.toThrow(); expect(route.getSnapshot()).toBe('creative'); route.dispose();
  route.rendered({ target: 'settings' }); expect(track).toHaveBeenCalledTimes(3);
});

it('writes the browser pathname so an assistant navigation survives reload', async () => {
  const { browserRoutes } = await import('../src/composition/adapters/browser.js');
  const host = window;
  host.history.replaceState(null, '', '/browser#browser');
  const { runtime } = testRuntime();
  const route = createNavigationController({ browser: browserRoutes({ host }), timers: runtime.timers, timeoutMs: 5000 });
  try {
    const action = route.apply({ input: { kind: 'navigate', actionId: 'open-audience', target: '/audience' } });
    route.rendered({ target: '/audience' });
    expect(await action).toMatchObject({ status: 'completed', target: '/audience' });
    expect(host.location.pathname).toBe('/audience');
    expect(currentRoute({ host })).toBe('#/audience');
    const back = Promise.withResolvers<void>();
    host.addEventListener('hashchange', () => back.resolve(), { once: true });
    host.history.back();
    await back.promise;
    expect(host.location.pathname).toBe('/browser');
    expect(route.getSnapshot()).toBe('browser');
  } finally { route.dispose(); host.history.replaceState(null, '', '/'); }
});

it('shows Observability at its address and forwards the former Diagnostics one', () => {
  const read = ({ pathname, search = '' }: { pathname: string; search?: string }) => currentRoute({ host: { location: { hash: '', pathname, search } as Location } });
  expect(read({ pathname: '/observability' })).toBe('#observability');
  expect(read({ pathname: '/diagnostics' })).toBe('#observability');
  expect(routeUrl({ route: '#observability' })).toBe('/observability');
  window.history.replaceState(null, '', '/diagnostics?view=jobs');
  const stop = installCleanRoutes();
  expect(window.location.pathname + window.location.search).toBe('/observability?view=jobs');
  expect(currentRoute()).toBe('#observability?view=jobs');
  stop();
  window.history.replaceState(null, '', '/');
  const shell = navigationGroups({ contributions: [] }).find(group => group.label === 'SYSTEM');
  expect(shell?.targets).toContain('observability');
  expect(ROUTES.observability.label).toBe('Observability');
});

it('opens Forms from the short /forms address', () => {
  const location = { hash: '', pathname: '/forms', search: '' } as Location;
  expect(currentRoute({ host: { location } })).toBe('#/settings/forms');
  window.history.replaceState(null, '', '/forms');
  const stop = installCleanRoutes();
  expect(window.location.pathname).toBe('/settings/forms');
  stop();
  window.history.replaceState(null, '', '/');
});
