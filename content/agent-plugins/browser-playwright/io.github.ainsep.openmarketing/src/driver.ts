import { browserDownloadMessage, browserLogCause, browserRefusal } from "@open-marketing/contracts";
import type { BrowserActReceipt, BrowserCapabilities, BrowserDriver, BrowserHandoffRequest, BrowserHandoffState, BrowserLookRequest, BrowserLookResult,
  BrowserTab, BrowserTabsRequest, BrowserTabsResult, CallOptions, Outcome } from "@open-marketing/contracts";
import { perform, plan } from "./actions.js";
import { createConnection } from "./connection.js";
import type { BrowserBackendInput, Live, TabState } from "./connection.js";
import type { launchChrome } from "./chrome.js";
import { find, holds, locate, readElement, snapshot } from "./snapshot.js";
import { captureCredential } from "./credential-capture.js";

const navigationTimeoutMs = 30_000;
const screenshotTimeoutMs = 5_000;
const scrollTimeoutMs = 2_000;
const waitPollMs = 100;

/** Every mandatory item works (S0 spike checks 1–8); no optional extras in v1. Uploads take OM media as local files;
 * downloads land in OM's folder on this computer. */
export const inappCapabilities: BrowserCapabilities = { contract: 1, label: "In-app browser", missing: [], upload: "host_files", download: "host_folder",
  approvesActionsItself: false, optional: { coordinates: false, profiles: false, script: false, devtools: false, dragDrop: false, resize: false, recording: false, batch: false } };

function ok<T>(required: { value: T }): Outcome<T> { return { ok: true, value: required.value }; }
function failed<T>(required: { message: string }): Outcome<T> { return { ok: false, error: { code: "unavailable", message: required.message, retryable: true } }; }
const stopResumeMs = 15_000; // upper bound: Playwright action and look timeouts are shorter
const delay = (input: { ms: number }) => new Promise<void>(resolve => { setTimeout(resolve, input.ms); });
const pageUrl = (required: { url: string }) => /^https?:/.test(required.url) ? required.url.slice(0, 2048) : "about:blank";

/** The server log keeps why a call failed. Only the first line: Playwright's call log after it can repeat typed text. */
function logFailure({ step, error }: { step: "navigate" | "call"; error: unknown }): void {
  process.stderr.write("browser." + step + " failed: " + browserLogCause({ text: String(error).split("\n", 1)[0]! }) + "\n");
}

async function navigate({ page, url }: { page: TabState["page"]; url: string }): Promise<Outcome<void>> {
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: navigationTimeoutMs });
    return ok({ value: undefined });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/^page\.goto: Download is starting(?:\s|$)/.test(message)) {
      logFailure({ step: "navigate", error });
      return failed({ message });
    }
    return { ok: false, error: { code: "unavailable", retryable: false,
      message: browserDownloadMessage } };
  }
}

/** BrowserDriver over OM's persistent Chrome profile with the desktop relay as a fallback. Construction is inert.
 * @example createBrowserBackend({ openCdpRelay }) */
export function createBrowserBackend(required: BrowserBackendInput,
  optional: { launch?: typeof launchChrome } = {}): BrowserDriver {
  const connection = createConnection(required, optional);
  const capabilities = required.profileRoot ? { ...inappCapabilities, label: "Open Marketing Chrome" } : inappCapabilities;
  let snapshots = 0;
  let interrupt = Promise.withResolvers<void>();
  const inFlight = new Set<Promise<unknown>>();

  function track<T>(input: { running: Promise<T> }): Promise<T> {
    inFlight.add(input.running);
    const done = () => { /* Both outcomes release the tracked operation and callers retain its promise. */ inFlight.delete(input.running); };
    input.running.then(done, done);
    return input.running;
  }

  /** Runs one call against the live connection; Stop-all, an aborted signal or a closed page end it as a refusal. */
  async function guarded<T>(input: { tabId?: string; run: (live: Live, tab?: TabState) => Promise<Outcome<T>> }, options?: CallOptions): Promise<Outcome<T>> {
    const started = interrupt;
    const interrupted = () => options?.signal?.aborted || started !== interrupt;
    if (interrupted()) return browserRefusal({ reason: "stopped" });
    const live = await connection.live();
    if (interrupted()) return browserRefusal({ reason: "stopped" });
    if (!live.ok) return live;
    const tab = input.tabId === undefined ? undefined : live.value.tabs.get(input.tabId);
    if (input.tabId !== undefined && (!tab || tab.released || tab.page.isClosed())) return browserRefusal({ reason: "tab_gone" });
    // Stop-all and an aborted signal answer at once; Stop-all also fails the page calls in flight (cdp-bridge cancel).
    const cut = Promise.withResolvers<Outcome<T>>();
    const stopped = () => cut.resolve(browserRefusal({ reason: "stopped" }));
    void started.promise.then(stopped);
    options?.signal?.addEventListener("abort", stopped, { once: true });
    try {
      return await Promise.race([track({ running: input.run(live.value, tab) }), cut.promise]);
    } catch (error) {
      if (tab?.page.isClosed()) return browserRefusal({ reason: "tab_gone" });
      logFailure({ step: "call", error });
      return failed({ message: "The Open Marketing browser call failed" });
    } finally { options?.signal?.removeEventListener("abort", stopped); }
  }

  function stale(input: { tab: TabState }): void { input.tab.generation += 1; input.tab.refs.clear(); }

  async function listTabs(input: { live: Live; openedTabId?: string; includeSites?: true }): Promise<Outcome<BrowserTabsResult>> {
    const visible = [...input.live.tabs.values()].filter(tab => !tab.released && !tab.page.isClosed());
    const idOf = new Map(visible.map(tab => [tab.page, tab.tabId]));
    const tabs: BrowserTab[] = await Promise.all(visible.map(async tab => {
      const opener = await tab.page.opener().catch(() => { /* The opener may have closed. The current tab is still valid. */ return null; });
      const openerTabId = opener ? idOf.get(opener) : undefined;
      if (openerTabId && input.live.tabs.get(openerTabId)?.protected) tab.protected = true;
      const title = tab.protected ? "" : await tab.page.title().catch(() => { /* Title metadata is optional when the tab navigates during listing. */ return ""; });
      return { tabId: tab.tabId, url: tab.protected ? "about:blank" : pageUrl({ url: tab.page.url() }),
        title: tab.protected ? "" : title.slice(0, 512), active: (input.openedTabId ?? input.live.active) === tab.tabId,
        ...(openerTabId ? { openerTabId } : {}), controller: tab.controller, dialogOpen: tab.dialog !== undefined };
    }));
    const recentSites = input.includeSites ? await input.live.profileSites?.list() : undefined;
    return ok({ value: recentSites?.length ? { tabs, recentSites } : { tabs } });
  }

  async function openTab(input: { live: Live; url?: string }): Promise<Outcome<BrowserTabsResult>> {
    const page = await input.live.context.newPage();
    const tab = connection.register({ live: input.live, page });
    input.live.active = tab.tabId;
    if (input.url) {
      const navigated = await navigate({ page, url: input.url });
      if (!navigated.ok) return navigated;
    }
    return listTabs({ live: input.live, openedTabId: tab.tabId });
  }

  async function tabOp(input: { live: Live; tab: TabState; request: Exclude<BrowserTabsRequest, { op: "list" | "open" }> }): Promise<Outcome<BrowserTabsResult>> {
    const { live, tab, request } = input;
    if (tab.protected && (request.op === "navigate" || request.op === "history")) return browserRefusal({ reason: "sensitive_field" });
    const navigation = { waitUntil: "domcontentloaded" as const, timeout: navigationTimeoutMs };
    stale({ tab });
    switch (request.op) {
      case "switch": live.active = tab.tabId; await tab.page.bringToFront(); break;
      case "close": await tab.page.close({ runBeforeUnload: false }); break;
      case "release": tab.released = true; break;
      case "navigate": {
        const navigated = await navigate({ page: tab.page, url: request.url });
        if (!navigated.ok) return navigated;
        break;
      }
      case "history": {
        const moves = { back: () => tab.page.goBack(navigation), forward: () => tab.page.goForward(navigation), reload: () => tab.page.reload(navigation) };
        await moves[request.direction]().catch(() => { /* End-of-history navigation can leave the page unchanged. Read back the current tab. */ return undefined; });
        break;
      }
    }
    return listTabs({ live });
  }

  async function screenshot(input: { tab: TabState; request: Extract<BrowserLookRequest, { op: "screenshot" }> }): Promise<Outcome<BrowserLookResult>> {
    const { tab, request } = input;
    const generation = tab.generation;
    const resolved = await Promise.all(request.mask.map(ref => locate({ tab, ref })));
    const masks = [];
    for (const found of resolved) {
      if (!found.ok) return found; // a mask that cannot be placed fails closed
      masks.push(found.value.locator);
    }
    const options = { type: "png" as const, mask: masks, maskColor: "#000000", timeout: screenshotTimeoutMs };
    let bytes: Buffer;
    if (request.ref) {
      const target = await locate({ tab, ref: request.ref });
      if (!target.ok) return target;
      bytes = await target.value.locator.screenshot(options);
    } else bytes = await tab.page.screenshot({ ...options, fullPage: request.fullPage });
    // Mask refs belong to the page that was inspected, so a concurrent navigation invalidates the image.
    if (tab.generation !== generation) return browserRefusal({ reason: "stale_ref", detail: "The page changed during capture. Take a fresh snapshot." });
    return ok({ value: { op: "screenshot", image: { mime: "image/png", bytes: new Uint8Array(bytes) }, screenshotId: "shot-" + input.tab.tabId + "-" + input.tab.generation } });
  }

  async function wait(input: { tab: TabState; request: Extract<BrowserLookRequest, { op: "wait" }> }): Promise<Outcome<BrowserLookResult>> {
    const deadline = Date.now() + input.request.timeoutMs;
    for (;;) {
      const result = await holds({ tab: input.tab, condition: input.request.until });
      if (!result.ok) return result;
      if (result.value || Date.now() >= deadline) return ok({ value: { op: "wait", passed: result.value } });
      await delay({ ms: Math.min(waitPollMs, Math.max(0, deadline - Date.now())) });
    }
  }

  async function scroll(input: { tab: TabState; request: Extract<BrowserLookRequest, { op: "scroll" }> }): Promise<Outcome<BrowserLookResult>> {
    const { direction, pixels, ref } = input.request;
    const dx = direction === "left" ? -pixels : direction === "right" ? pixels : 0;
    const dy = direction === "up" ? -pixels : direction === "down" ? pixels : 0;
    if (!ref) { await input.tab.page.mouse.wheel(dx, dy); return ok({ value: { op: "scroll" } }); }
    const found = await locate({ tab: input.tab, ref });
    if (!found.ok) return found;
    await found.value.locator.evaluate((element, delta) => element.scrollBy(delta.dx, delta.dy), { dx, dy }, { timeout: scrollTimeoutMs });
    return ok({ value: { op: "scroll" } });
  }

  function lookRefusal({ tab }: { tab: TabState }): Outcome<never> | undefined {
    if (tab.protected) return browserRefusal({ reason: "sensitive_field", detail: "use secure capture or handoff on this tab" });
    if (tab.dialog) return browserRefusal({ reason: "dialog_open", detail: "A dialog is holding this tab. Handle the dialog before looking again." });
  }

  async function lookAt(input: { tab: TabState; request: BrowserLookRequest & { live?: true } }): Promise<Outcome<BrowserLookResult>> {
    const { tab, request } = input;
    const refusal = lookRefusal({ tab });
    if (refusal) return refusal;
    switch (request.op) {
      case "snapshot": { const taken = await snapshot({ tab, includeText: request.includeText, snapshotId: "s" + ++snapshots }); return taken.ok ? ok({ value: { op: "snapshot", snapshot: taken.value } }) : taken; }
      case "find": { const found = await find({ tab, query: request.query, role: request.role }); return found.ok ? ok({ value: { op: "find", matches: found.value } }) : found; }
      case "element": { const element = await readElement({ tab, ref: request.ref, live: request.live }); return element.ok ? ok({ value: { op: "element", element: element.value } }) : element; }
      case "screenshot": return screenshot({ tab, request });
      case "wait": return wait({ tab, request });
      case "verify": { const result = await holds({ tab, condition: request.condition }); return result.ok ? ok({ value: { op: "verify", passed: result.value } }) : result; }
      case "scroll": return scroll({ tab, request });
    }
  }

  async function act(input: { live: Live; tab: TabState } & Omit<Parameters<BrowserDriver["act"]>[0], "tabId">): Promise<Outcome<BrowserActReceipt>> {
    if (input.tab.controller === "user") return browserRefusal({ reason: "needs_user", detail: "the user has this tab; wait until they resume" });
    if (input.tab.protected) return browserRefusal({ reason: "sensitive_field" });
    const planned = await plan({ tab: input.tab, action: input.action, localFiles: input.localFiles });
    if (!planned.ok) return planned;
    if (input.tab.protected) return browserRefusal({ reason: "sensitive_field" });
    if (input.protectResult) input.tab.protected = true;
    stale({ tab: input.tab }); // refs are stale after any action, whatever its outcome
    const result = await perform({ live: input.live, tab: input.tab, dispatch: planned.value });
    if (!result.ok || !input.tab.protected) return result;
    const { navigated, newTabId } = result.value.observed;
    return ok({ value: { status: result.value.status, observed: { navigated, ...(newTabId ? { newTabId } : {}) } } });
  }

  function handoff(input: { tab: TabState; request: BrowserHandoffRequest }): Promise<Outcome<BrowserHandoffState>> {
    const { tab, request } = input;
    if (request.op === "request") { tab.controller = "user"; stale({ tab }); void tab.page.bringToFront().catch(() => { /* The handoff already grants the user control even if the host cannot raise the window. */ return undefined; }); }
    if (request.op === "resume") { tab.controller = "agent"; stale({ tab }); }
    const state = tab.controller === "user" ? "waiting_for_user" : request.op === "resume" ? "resumed" : "agent";
    return Promise.resolve(ok({ value: { tabId: tab.tabId, state } }));
  }

  return {
    capabilities: () => capabilities,
    tabs: (request, options) => guarded({ tabId: request.op === "list" || request.op === "open" ? undefined : request.tabId, run: (live, tab) => {
      if (request.op === "list") return listTabs({ live, includeSites: true });
      if (request.op === "open") return openTab({ live, url: request.url });
      return tabOp({ live, tab: tab!, request });
    } }, options),
    look: (request, options) => guarded({ tabId: request.tabId, run: async (_live, tab) => {
      const result = await lookAt({ tab: tab!, request });
      return tab!.protected ? browserRefusal({ reason: "sensitive_field", detail: "use secure capture or handoff on this tab" }) : result;
    } }, options),
    act: (request, options) => guarded({ tabId: request.tabId, run: (live, tab) => act({ ...request, live, tab: tab! }) }, options),
    captureCredential: (request, options) => guarded({ tabId: request.tabId,
      run: (_live, tab) => captureCredential({ ...request, tab: tab! }, options) }, options),
    handoff: (request, options) => guarded({ tabId: request.tabId, run: (_live, tab) => handoff({ tab: tab!, request }) }, options),
    async stop() {
      interrupt.resolve();
      interrupt = Promise.withResolvers<void>();
      const live = await connection.peek();
      await live?.cancel();
      const settled = Promise.allSettled(inFlight);
      const deadline = Promise.withResolvers<void>();
      const deadlineTimer = setTimeout(deadline.resolve, stopResumeMs);
      void Promise.race([settled, deadline.promise]).then(() => {
        clearTimeout(deadlineTimer);
        live?.resume();
      });
      for (const tab of live?.tabs.values() ?? []) stale({ tab });
      return ok({ value: undefined });
    },
    dispose: () => connection.close(),
  };
}
