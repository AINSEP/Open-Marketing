/** Browser-level CDP shim over page-level sessions relayed from the desktop's in-process debugger.
 * Produces the transport playwright-core's connectOverCDP(transport) takes.
 * Session/target bookkeeping adapted from Playwright's crExtensionBrowserModel.ts
 * (Copyright (c) Microsoft Corporation, Apache License 2.0; see NOTICE). Ported from the S0 spike's bridge.js.
 */
import type { ConnectOverCDPTransport } from "playwright-core";
import type { CdpRelayCommand, CdpRelayEvent, CdpRelayPort, CdpRelayReply } from "./relay.js";

type CdpMessage = { id?: number; method?: string; params?: Record<string, unknown>; sessionId?: string };
type TargetInfo = { targetId: string; type: string; url: string; title: string; attached: boolean; browserContextId?: string; openerId?: string };
type Tab = { tabId: number; opener?: number; sessionId?: string; targetInfo?: TargetInfo; children: Set<string>; attaching?: Promise<Tab | undefined> };
type Params = Record<string, unknown>;
/** Page calls that act on or poll the page. Stop fails the ones in flight and refuses new ones until the stopped calls settle:
 * Playwright retries protocol errors until its own timeout, so nothing reaches the page after Stop. */
const cancellable = /^(Runtime\.(evaluate|callFunctionOn)|Input\.|DOM\.|Page\.(navigate|reload))/;

/** Bridge one relay into one Playwright transport. Closing the transport closes the relay; windows stay open.
 * @example const bridge = createCdpBridge({ relay }); await chromium.connectOverCDP(bridge.transport);
 * @complexity O(tabs) per browser-level command; O(1) per page message. */
export function createCdpBridge(required: { relay: CdpRelayPort }): { transport: ConnectOverCDPTransport; cancel: () => void; resume: () => void } {
  const { relay } = required;
  const tabs = new Map<number, Tab>();
  let autoAttach = false;
  let nextSession = 1;
  let closed = false;
  let stopping = false;
  const pending = new Map<number, (reply: CdpRelayReply) => void>();
  const transport: ConnectOverCDPTransport = { send: message => handle({ message: message as CdpMessage }), close: () => close() };

  // One CDP message per macrotask, in order (gotcha 1): Node IPC hands several over in one tick, and Playwright adds some
  // listeners in promise continuations (Page.lifecycleEvent after Page.getFrameTree), so same-tick delivery loses events.
  const queue: object[] = [];
  let draining = false;
  function drain(): void {
    const message = queue.shift();
    if (!closed && message) transport.onmessage?.(message);
    if (queue.length) setImmediate(drain); else draining = false;
  }
  function emit(input: { message: object }): void {
    queue.push(input.message);
    if (!draining) { draining = true; setImmediate(drain); }
  }
  function find(input: { matches: (tab: Tab) => boolean }): Tab | undefined { return [...tabs.values()].find(input.matches); }
  function bySession(input: { sessionId: string }): Tab | undefined { return find({ matches: tab => tab.sessionId === input.sessionId || tab.children.has(input.sessionId) }); }
  function call(input: { command: CdpRelayCommand }): Promise<unknown> {
    return new Promise((resolve, reject) => relay.call({ command: input.command, callback: reply => reply.error ? reject(reply.error) : resolve(reply.result) }));
  }

  function onPageEvent(input: { event: Extract<CdpRelayEvent, { t: "cdp" }> }): void {
    const { event } = input;
    const tab = tabs.get(event.tabId);
    if (!tab?.sessionId) return; // not exposed to Playwright yet
    const params = (event.params ?? {}) as Params;
    if (event.method === "Target.attachedToTarget") tab.children.add(String(params.sessionId));
    if (event.method === "Target.detachedFromTarget") tab.children.delete(String(params.sessionId));
    emit({ message: { sessionId: event.sessionId || tab.sessionId, method: event.method, params } });
  }

  async function attachTab(input: { tabId: number }): Promise<Tab | undefined> {
    const tab = tabs.get(input.tabId);
    if (!tab || tab.sessionId) return tab;
    tab.attaching ??= (async () => {
      const { targetInfo } = await call({ command: { t: "cmd", tabId: input.tabId, method: "Target.getTargetInfo" } }) as { targetInfo: TargetInfo };
      const openerId = tab.opener === undefined ? undefined : tabs.get(tab.opener)?.targetInfo?.targetId;
      tab.targetInfo = { ...targetInfo, type: "page", attached: true, browserContextId: targetInfo.browserContextId || "om-default", openerId: targetInfo.openerId || openerId };
      tab.sessionId = "om-tab-" + nextSession++;
      emit({ message: { method: "Target.attachedToTarget", params: { sessionId: tab.sessionId, targetInfo: tab.targetInfo, waitingForDebugger: false } } });
      return tab;
    })();
    return tab.attaching;
  }

  function detachTab(input: { tabId: number }): void {
    const tab = tabs.get(input.tabId);
    tabs.delete(input.tabId);
    if (tab?.sessionId) emit({ message: { method: "Target.detachedFromTarget", params: { sessionId: tab.sessionId, targetId: tab.targetInfo?.targetId } } });
  }

  function onRelayEvent(input: { event: CdpRelayEvent }): void {
    const { event } = input;
    if (event.t === "tab") {
      tabs.set(event.tabId, { tabId: event.tabId, opener: event.opener, children: new Set() });
      if (autoAttach) void attachTab({ tabId: event.tabId }).catch(() => { /* A target can disappear before the auto-attach request arrives. */ return undefined; });
    } else if (event.t === "cdp") onPageEvent({ event });
    else if (event.t === "gone") detachTab({ tabId: event.tabId });
    else if (event.t === "closed") close();
  }
  const unsubscribe = relay.on({ listener: event => onRelayEvent({ event }) });

  const empty = async () => ({});
  /** Browser-level methods the shim answers itself; everything else browser-level goes through any attached tab. */
  const browserMethods: Record<string, (input: { params: Params }) => Promise<unknown>> = {
    "Browser.getVersion": async () => ({ protocolVersion: "1.3", product: "Chrome/" + relay.hello.chrome, revision: "", userAgent: relay.hello.userAgent, jsVersion: "" }),
    "Target.setAutoAttach": async () => { autoAttach = true; await Promise.all([...tabs.keys()].map(tabId => attachTab({ tabId }))); return {}; },
    "Target.getTargetInfo": async () => ({ targetInfo: { targetId: "om-browser", type: "browser", title: "", url: "", attached: true } }),
    "Target.createTarget": async ({ params }) => {
      const url = typeof params.url === "string" && params.url !== "about:blank" ? params.url : undefined;
      const { tabId } = await call({ command: { t: "open", url } }) as { tabId: number };
      const tab = await attachTab({ tabId });
      if (!tab?.targetInfo) throw new Error("The new window closed before it could be used");
      return { targetId: tab.targetInfo.targetId };
    },
    "Target.closeTarget": async ({ params }) => {
      const tab = find({ matches: candidate => candidate.targetInfo?.targetId === params.targetId });
      if (!tab) return { success: false };
      await call({ command: { t: "close", tabId: tab.tabId } });
      return { success: true };
    },
    "Target.getBrowserContexts": async () => ({ browserContextIds: [] }),
    "Target.createBrowserContext": async () => { throw new Error("Separate browser contexts are not supported in the in-app browser"); },
    "Browser.setDownloadBehavior": empty, // downloads belong to the desktop's will-download
    "Target.setDiscoverTargets": empty,
    "Target.activateTarget": empty,
    "Browser.close": empty,
  };

  function browserCommand(input: { method: string; params: Params }): Promise<unknown> {
    const own = browserMethods[input.method];
    if (own) return own({ params: input.params });
    const any = find({ matches: tab => tab.sessionId !== undefined });
    if (!any) return Promise.reject(new Error("No attached tab for browser-level " + input.method));
    return call({ command: { t: "cmd", tabId: any.tabId, method: input.method, params: input.params } });
  }

  function replier(input: { message: CdpMessage }): (reply: CdpRelayReply) => void {
    const { id, sessionId } = input.message;
    let answered = false;
    const answer = (reply: CdpRelayReply) => {
      if (answered) return; // the desktop's late reply after a Stop
      answered = true;
      if (id !== undefined) pending.delete(id);
      // Playwright asserts on messages for sessions it already disposed (a tab closed mid-command): drop them (gotcha 3).
      if (closed || (sessionId && !bySession({ sessionId }))) return;
      emit({ message: reply.error ? { id, sessionId, error: { code: -32000, message: reply.error.message } } : { id, sessionId, result: reply.result ?? {} } });
    };
    if (id !== undefined && sessionId && cancellable.test(input.message.method ?? "")) pending.set(id, answer);
    return answer;
  }

  /** Fails every cancellable page call still waiting on the desktop and refuses new ones until resume(). */
  function cancel(): void {
    stopping = true;
    for (const answer of [...pending.values()]) answer({ error: new Error("Stopped by the owner") });
  }

  // Page-session commands answer through a synchronous callback (gotcha 2): a promise hop would let later events overtake the reply.
  function handle(input: { message: CdpMessage }): void {
    const { message } = input;
    const reply = replier(input);
    const method = message.method ?? "";
    if (!message.sessionId) {
      browserCommand({ method, params: message.params ?? {} }).then(result => reply({ result }), (error: unknown) => reply({ error: error instanceof Error ? error : new Error(String(error)) }));
      return;
    }
    const top = find({ matches: tab => tab.sessionId === message.sessionId });
    const owner = top ?? bySession({ sessionId: message.sessionId });
    if (!owner) return reply({ error: new Error("No tab for session " + message.sessionId) });
    if (stopping && cancellable.test(method)) return reply({ error: new Error("Stopped by the owner") });
    // The desktop raises the window; Page.bringToFront alone does not focus an Electron window.
    if (top && method === "Page.bringToFront") return relay.call({ command: { t: "focus", tabId: owner.tabId }, callback: reply });
    relay.call({ command: { t: "cmd", tabId: owner.tabId, method, params: message.params, sessionId: top ? undefined : message.sessionId }, callback: reply });
  }

  function close(): void {
    if (closed) return;
    closed = true;
    unsubscribe();
    relay.close({});
    transport.onclose?.("in-app browser relay closed");
  }

  return { transport, cancel, resume: () => { stopping = false; } };
}
