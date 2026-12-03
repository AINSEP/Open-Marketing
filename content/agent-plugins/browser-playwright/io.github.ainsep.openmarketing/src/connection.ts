import type { Browser, BrowserContext, Dialog, Page } from "playwright-core";
import type { Outcome } from "@open-marketing/contracts";
import { createCdpBridge } from "./cdp-bridge.js";
import type { CdpRelayEvent, OpenCdpRelay } from "./relay.js";

/** One agent-visible tab: refs from the latest snapshot are `<generation>.<playwright ref>`; any action bumps the generation. */
export type TabState = { tabId: string; page: Page; generation: number; refs: Map<string, { role: string; name: string }>;
  dialog?: Dialog; controller: "agent" | "user"; released: boolean };
export type Download = Extract<CdpRelayEvent, { t: "download" }>;
export type Live = { browser: Browser; context: BrowserContext; tabs: Map<string, TabState>; downloads: { count: number; last?: Download }; windowsOpened: { count: number }; active?: string;
  /** Stop: fail page calls in flight and refuse new ones until resume. */ cancel: () => void; resume: () => void };

/** Lazy connection to the in-app browser: relay → CDP shim → playwright-core. Reconnects after the desktop drops it.
 * @example const connection = createConnection({ openCdpRelay }); const live = await connection.live();
 * @complexity O(open tabs) on connect. */
export function createConnection(required: { openCdpRelay: OpenCdpRelay }) {
  let current: Promise<Outcome<Live>> | undefined;
  let nextTab = 1;

  function register(input: { live: Live; page: Page }): TabState {
    const existing = [...input.live.tabs.values()].find(tab => tab.page === input.page);
    if (existing) return existing;
    const tab: TabState = { tabId: "t" + nextTab++, page: input.page, generation: 1, refs: new Map(), controller: "agent", released: false };
    input.live.tabs.set(tab.tabId, tab);
    // beforeunload is decided by the desktop (it always leaves the page); anything else waits for the agent or the user.
    input.page.on("dialog", dialog => { if (dialog.type() === "beforeunload") void dialog.accept().catch(() => undefined); else tab.dialog = dialog; });
    input.page.on("close", () => { input.live.tabs.delete(tab.tabId); });
    return tab;
  }

  async function connect(): Promise<Outcome<Live>> {
    const relay = await required.openCdpRelay({});
    if (!relay.ok) return relay;
    const bridge = createCdpBridge({ relay: relay.value }); // subscribes first: it receives the replayed tabs
    const downloads: Live["downloads"] = { count: 0 };
    const windowsOpened = { count: 0 };
    relay.value.on({ listener: event => {
      if (event.t === "download") { downloads.count += 1; downloads.last = event; }
      if (event.t === "tab") windowsOpened.count += 1;
    } });
    try {
      const { chromium } = await import("playwright-core");
      const browser = await chromium.connectOverCDP(bridge.transport, { timeout: 15_000, artifactsDir: relay.value.artifactsDir });
      const context = browser.contexts()[0]!;
      const live: Live = { browser, context, tabs: new Map(), downloads, windowsOpened, cancel: bridge.cancel, resume: bridge.resume };
      for (const page of context.pages()) register({ live, page });
      context.on("page", page => { register({ live, page }); });
      browser.on("disconnected", () => { current = undefined; });
      return { ok: true, value: live };
    } catch {
      bridge.transport.close();
      return { ok: false, error: { code: "unavailable", message: "The in-app browser did not answer; reopen Open Marketing and try again", retryable: true } };
    }
  }

  return {
    register,
    live(): Promise<Outcome<Live>> {
      current ??= connect().then(outcome => { if (!outcome.ok) current = undefined; return outcome; });
      return current;
    },
    /** The current connection only; never connects. */
    async peek(): Promise<Live | undefined> {
      const outcome = await current;
      return outcome?.ok ? outcome.value : undefined;
    },
    async close(): Promise<void> {
      const outcome = await current;
      current = undefined;
      if (outcome?.ok) await outcome.value.browser.close().catch(() => undefined); // closes the transport only; windows stay open
    },
  };
}
export type Connection = ReturnType<typeof createConnection>;
