import type { BrowserContext, Dialog, Download as PlaywrightDownload, Page } from "playwright-core";
import { browserLogCause, type Outcome } from "@open-marketing/contracts";
import { createCdpBridge } from "./cdp-bridge.js";
import { chromeMissing, launchChrome, saveChromeDownload } from "./chrome.js";
import type { OpenCdpRelay } from "./relay.js";

/** One agent-visible tab: refs from the latest snapshot are `<generation>.<playwright ref>`; any action bumps the generation. */
export type TabState = { tabId: string; page: Page; generation: number; refs: Map<string, { role: string; name: string }>;
  dialog?: Dialog; controller: "agent" | "user"; released: boolean; protected?: true };
type Download = { name: string; bytes: number; state: string };
type SavedDownload = Awaited<ReturnType<typeof saveChromeDownload>>;
type BrowserSession = { savedDownload?: (required: { download: PlaywrightDownload }) => Promise<SavedDownload>; context: BrowserContext; close: () => Promise<void>; cancel: () => void | Promise<void>; resume: () => void };
export type Live = BrowserSession & { tabs: Map<string, TabState>; downloads: { count: number; last?: Download }; windowsOpened: { count: number }; active?: string };

/** Open the OM Chrome profile or the in-app relay on first use. Reconnect after the owned window closes.
 * @example const connection = createConnection({ openCdpRelay }); const live = await connection.live();
 * @complexity O(open tabs) on connect. */
export function createConnection(required: { openCdpRelay: OpenCdpRelay; profileRoot?: string },
  optional: { launch?: typeof launchChrome } = {}) {
  let current: Promise<Outcome<Live>> | undefined;
  let nextTab = 1;

  function register(input: { live: Live; page: Page }): TabState {
    const existing = [...input.live.tabs.values()].find(tab => tab.page === input.page);
    if (existing) return existing;
    const tab: TabState = { tabId: "t" + nextTab++, page: input.page, generation: 1, refs: new Map(), controller: "agent", released: false };
    input.live.tabs.set(tab.tabId, tab);
    input.page.on("popup", page => {
      if (tab.protected) register({ live: input.live, page }).protected = true;
    });
    input.page.on("framenavigated", frame => {
      if (frame !== input.page.mainFrame()) return;
      tab.generation += 1;
      tab.refs.clear();
    });
    // beforeunload is decided by the desktop (it always leaves the page); anything else waits for the agent or the user.
    input.page.on("dialog", dialog => { if (dialog.type() === "beforeunload") void dialog.accept().catch(() => undefined); else tab.dialog = dialog; });
    input.page.on("close", () => { input.live.tabs.delete(tab.tabId); });
    return tab;
  }

  function attach(input: BrowserSession & Pick<Live, "downloads" | "windowsOpened">): Live {
    const live: Live = { ...input, tabs: new Map() };
    for (const page of live.context.pages()) register({ live, page });
    live.context.on("page", page => { register({ live, page }); });
    const opening = current;
    live.context.on("close", () => { if (current === opening) current = undefined; });
    return live;
  }

  async function connectInApp(): Promise<Outcome<Live>> {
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
      return { ok: true, value: attach({ context, downloads, windowsOpened, cancel: bridge.cancel, resume: bridge.resume,
        close: () => browser.close() }) };
    } catch {
      bridge.transport.close();
      return { ok: false, error: { code: "unavailable", message: "The in-app browser did not answer; reopen Open Marketing and try again", retryable: true } };
    }
  }

  async function connectChrome(input: { profileRoot: string }): Promise<Outcome<Live>> {
    try {
      const context = await (optional.launch ?? launchChrome)(input);
      const close = () => context.close().catch(() => undefined);
      const downloads: Live["downloads"] = { count: 0 };
      const windowsOpened = { count: 0 };
      const saved = new WeakMap<PlaywrightDownload, Promise<SavedDownload>>();
      function savedDownload({ download }: { download: PlaywrightDownload }) {
        const existing = saved.get(download);
        if (existing) return existing;
        const pending = saveChromeDownload({ ...input, download });
        saved.set(download, pending);
        return pending;
      }
      const watch = (page: Page) => {
        page.on("download", download => {
          void savedDownload({ download }).then(last => { downloads.last = last; downloads.count += 1; }).catch(() => undefined);
        });
      };
      context.pages().forEach(watch);
      context.on("page", page => { windowsOpened.count += 1; watch(page); });
      return { ok: true, value: attach({ context, close, cancel: close, resume: () => undefined, downloads, windowsOpened, savedDownload }) };
    } catch (error) {
      if (chromeMissing({ error })) return connectInApp();
      // The model gets fixed advice; the server log keeps why the launch failed (binary, profile, process output).
      process.stderr.write("browser.launch failed: " + browserLogCause({ text: String(error) }) + "\n");
      return { ok: false, error: { code: "unavailable", message: "Open Marketing could not open its Google Chrome profile. Close any other Open Marketing Chrome window and try again.", retryable: true } };
    }
  }

  function connect(): Promise<Outcome<Live>> {
    return required.profileRoot ? connectChrome({ profileRoot: required.profileRoot }) : connectInApp();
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
      if (outcome?.ok) await outcome.value.close().catch(() => undefined);
    },
  };
}
export type Connection = ReturnType<typeof createConnection>;
