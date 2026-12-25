import { isAbsolute } from "node:path";
import type { McpStdioChannel } from "@jini-ai/mcp/federation";
import type { AinsepChannelPort } from "../src/index.js";

/** Structural subset of the browser suite's FakePage, so one fixture serves every backend. */
export type DoublePage = { url: string; title: string; text: string;
  elements: readonly { ref: string; name: string; role: string; tag: string; inputType?: string; frameOrigin: string }[]; onClick?: Record<string, { dialog?: string }> };
type Tab = { page: DoublePage; values: Map<string, string>; refs: Map<string, string>; dialog?: { type: "confirm"; message: string }; watching: boolean;
  handoff: boolean; staged: Set<string> };
type Args = Record<string, unknown> & { tabId?: number; ref?: string };
type Handler = (required: { args: Args; tab: Tab; tabId: number }) => unknown;

const firefoxTools = new Set(["browser_request_tab", "browser_list_tabs", "browser_release_tab", "browser_snapshot", "browser_element", "browser_find",
  "browser_wait", "browser_click", "browser_type", "browser_press", "browser_verify", "browser_navigate", "browser_tab", "browser_upload", "browser_download", "browser_handoff"]);
const tablessTools = new Set(["browser_list_tabs", "browser_request_tab"]);
const dialogTools = new Set(["browser_dialog", "browser_handoff", "browser_release_tab"]);

/** In-memory AINSEP 0.6.0 companion speaking newline JSON-RPC (mcp.mjs result shapes and error texts). A scripted user approves
 * every sidebar prompt. Grants belong to one connection: `drop()` closes it, and the next connection starts with no shared tabs. */
export function createCompanionDouble(required: { pages: Record<string, DoublePage>; shared: readonly string[] }, optional: { browser?: "chrome" | "firefox"; legacyUpload?: boolean } = {}) {
  const tabs = new Map<number, Tab>();
  const calls: { name: string; args: Args }[] = [];
  const launches: { command: string; args: readonly string[] }[] = [];
  let grants = new Set<number>();
  let closeCurrent: (() => void) | undefined;
  let nextTab = 0;
  let snapshots = 0;

  function openTab(input: { url: string }): number {
    const page = structuredClone(required.pages[input.url] ?? { url: input.url, title: "", text: "", elements: [] });
    tabs.set(++nextTab, { page, values: new Map(), refs: new Map(), watching: false, handoff: false, staged: new Set() });
    return nextTab;
  }
  for (const url of required.shared) grants.add(openTab({ url }));

  function named(input: { tab: Tab; ref?: string }) {
    const name = input.ref === undefined ? undefined : input.tab.refs.get(input.ref);
    const element = input.tab.page.elements.find(item => item.ref === name);
    if (!element) throw new Error("Stale or unknown element reference. Take a fresh snapshot.");
    return element;
  }
  const sameOrigin = (input: { tab: Tab; url: unknown }) => typeof input.url === "string" && URL.canParse(input.url) && new URL(input.url).origin === new URL(input.tab.page.url).origin;
  function textCheck(input: { tab: Tab; query: unknown; present: boolean }): boolean { return input.tab.page.text.includes(String(input.query)) === input.present; }

  const handlers: Record<string, Handler> = {
    browser_snapshot({ args, tab, tabId }) {
      const id = `00000000-0000-4000-8000-${String(++snapshots).padStart(12, "0")}`;
      tab.refs = new Map(tab.page.elements.map((item, index) => [`${id}:${index + 1}`, item.ref]));
      const shown = (input: { name: string }) => { const item = tab.page.elements.find(e => e.ref === input.name)!; const manual = item.inputType === "password";
        return { item, row: { role: item.role, label: manual ? "Sensitive field" : item.name, disabled: false, manual } }; };
      const rows = [...tab.refs].map(([ref, name]) => ({ ref, ...shown({ name }) }));
      const origin = new URL(tab.page.url).origin;
      const frame = (input: { url: string; frameId: number; inFrame: boolean }) => ({ frameId: input.frameId, url: input.url, title: tab.page.title, omitted: false,
        elements: rows.filter(r => (r.item.frameOrigin !== origin) === input.inFrame).map(r => ({ ref: r.ref, ...r.row })), ...(args.includeText && !input.inFrame ? { text: tab.page.text } : {}) });
      const embedded = [...new Set(rows.map(r => r.item.frameOrigin).filter(o => o !== origin))];
      return { tabId, untrustedPageContent: true, skippedFrames: 0, frames: [frame({ url: tab.page.url, frameId: 0, inFrame: false }), ...embedded.map((o, i) => frame({ url: o + "/", frameId: i + 1, inFrame: true }))] };
    },
    browser_element({ args, tab, tabId }) {
      const item = named({ tab, ref: args.ref });
      return { tabId, untrustedPageContent: true, element: { tag: item.tag, role: item.role, label: item.name, disabled: false, manual: false, ...(item.inputType ? { inputType: item.inputType } : {}) } };
    },
    browser_wait: ({ args, tab, tabId }) => ({ tabId, until: args.until, conditionMet: args.ref ? Boolean(named({ tab, ref: args.ref })) : textCheck({ tab, query: args.query, present: args.until !== "absent" }) }),
    browser_verify({ args, tab, tabId }) {
      if (args.query !== undefined) return { tabId, condition: args.condition, conditionMet: textCheck({ tab, query: args.query, present: args.condition === "text_present" }) };
      const item = named({ tab, ref: args.ref });
      return { tabId, condition: args.condition, conditionMet: args.condition === "value" ? tab.values.get(item.ref) === args.value : args.condition !== "hidden" };
    },
    browser_type({ args, tab, tabId }) { tab.values.set(named({ tab, ref: args.ref }).ref, String(args.text)); return { tabId, action: "type", dispatched: true, verified: true }; },
    browser_click({ args, tab, tabId }) {
      const message = tab.page.onClick?.[named({ tab, ref: args.ref }).ref]?.dialog;
      if (message === undefined || !tab.watching) return { tabId, action: "click", dispatched: true, observed: "No immediate page change was observed." };
      tab.dialog = { type: "confirm", message };
      return { tabId, action: "click", dispatched: "queued", requiresDialog: true, observed: "Chrome opened a JavaScript dialog. Handle it before continuing." };
    },
    browser_press: ({ args, tab, tabId }) => (named({ tab, ref: args.ref }), { tabId, action: "press", dispatched: true }),
    browser_dialog({ args, tab, tabId }) {
      if (args.action === "watch") { tab.watching = true; return { tabId, watching: true }; }
      if (args.action === "status") return { tabId, watching: tab.watching, dialog: tab.dialog ? { id: "d1", ...tab.dialog, manual: false } : null, untrustedPageContent: true };
      if (!tab.dialog) throw new Error("There is no observed dialog in this tab.");
      const type = tab.dialog.type;
      tab.dialog = undefined;
      return { tabId, dispatched: true, type, accepted: args.action === "accept" };
    },
    browser_screenshot: ({ tabId }) => ({ tabId, regionsMasked: 1, width: 2, height: 2, screenshotId: "11111111-1111-4111-8111-111111111111", image: { mimeType: "image/jpeg", data: "/9j/4AAQ" } }),
    browser_upload({ args, tab, tabId }) {
      named({ tab, ref: args.ref });
      if (args.paths !== undefined && args.fileIds !== undefined) throw new Error("Choose one upload source.");
      if (Array.isArray(args.paths) && !optional.legacyUpload && args.paths.every(isAbsolute)) return { tabId, action: "upload", dispatched: true };
      if (!Array.isArray(args.fileIds) || !args.fileIds.every(id => tab.staged.has(id))) throw new Error("Select files again in the side panel.");
      return { tabId, action: "upload", dispatched: true };
    },
    browser_download({ args, tab, tabId }) {
      if (!sameOrigin({ tab, url: args.url })) throw new Error("Download URLs must be on the shared origin and omit fragments.");
      return { tabId, downloadId: 7, filename: "report.csv", bytes: 42 };
    },
    browser_navigate({ args, tab, tabId }) {
      if (!sameOrigin({ tab, url: args.url })) throw new Error("Navigation is limited to the shared site.");
      tab.page = structuredClone(required.pages[String(args.url)] ?? { ...tab.page, url: String(args.url) });
      tab.refs = new Map();
      return { tabId, dispatched: true };
    },
    browser_tab({ args, tab, tabId }) {
      if (args.action === "focus") return { tabId, focused: true };
      if (args.action === "close") { tabs.delete(tabId); grants.delete(tabId); return { tabId, disposed: true }; }
      if (!sameOrigin({ tab, url: args.url })) throw new Error("New tabs must start on the shared origin.");
      const child = openTab({ url: String(args.url) });
      grants.add(child);
      return { tabId: child, opened: true, shared: true, grouped: true };
    },
    browser_release_tab({ tabId }) { grants.delete(tabId); return { released: true }; },
    browser_handoff({ args, tab, tabId }) {
      if (args.action === "request") { tab.handoff = true; tab.refs = new Map(); }
      return { tabId, status: tab.handoff ? "waiting_for_user" : "ready" };
    },
  };

  function shared(input: { args: Args }): { tab: Tab; tabId: number } {
    const tabId = Number(input.args.tabId);
    const tab = tabs.get(tabId);
    if (!tab || !grants.has(tabId)) throw new Error("This tab is not shared with your session.");
    return { tab, tabId };
  }

  function tool(input: { name: string; args: Args }): unknown {
    calls.push(input);
    if (optional.browser === "firefox" && !firefoxTools.has(input.name)) throw new Error("This tool is unavailable in Firefox.");
    if (input.name === "browser_list_tabs") return { tabs: [...grants].map(tabId => ({ tabId, url: tabs.get(tabId)!.page.url })), paused: false };
    if (input.name === "browser_open") { const tabId = openTab({ url: String(input.args.url) }); grants.add(tabId); return { tabId, shared: true }; }
    if (tablessTools.has(input.name)) return { status: "waiting_for_user", next: "Ask the user to open Ainsep and share a tab with this session." };
    const target = shared({ args: input.args });
    if (target.tab.handoff && input.name !== "browser_handoff") throw new Error("The tab is waiting for you to resume it in the sidebar.");
    if (target.tab.dialog && !dialogTools.has(input.name)) throw new Error("Handle the Chrome dialog before using other tools in this tab.");
    const handler = handlers[input.name];
    if (!handler) throw new Error("Unknown Ainsep tool.");
    return handler({ args: input.args, ...target });
  }

  function respond(input: { id: unknown; params: { name: string; arguments: Args } }): unknown {
    try {
      const { image, ...metadata } = tool({ name: input.params.name, args: input.params.arguments }) as { image?: { mimeType: string; data: string } };
      return { content: [{ type: "text", text: JSON.stringify(metadata) }, ...(image ? [{ type: "image", ...image }] : [])], structuredContent: metadata };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: (error as Error).message }] };
    }
  }

  const openChannel: AinsepChannelPort = async launch => {
    launches.push(launch);
    if (launches.length > 1) grants = new Set();
    let listener: ((required: { message: string }) => void) | undefined;
    let closed: ((required: { reason: string }) => void) | undefined;
    const reply = (input: { message: Record<string, unknown> }) => queueMicrotask(() => listener?.({ message: JSON.stringify({ jsonrpc: "2.0", ...input.message }) }));
    const channel: McpStdioChannel = {
      send({ message }) {
        const request = JSON.parse(message) as { id?: unknown; method: string; params: { protocolVersion?: string; name: string; arguments: Args } };
        if (request.id === undefined) return;
        if (request.method === "initialize") reply({ message: { id: request.id, result: { protocolVersion: request.params.protocolVersion ?? "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "ainsep-browser", version: "0.6.0" } } } });
        else if (request.method === "tools/list") {
          const list = { tools: [{ name: "browser_upload", inputSchema: { type: "object", properties: {
            fileIds: { type: "array" }, ...(optional.legacyUpload ? {} : { paths: { type: "array" } }),
          } } }] };
          reply({ message: { id: request.id, result: list } });
        }
        else if (request.method === "tools/call") reply({ message: { id: request.id, result: respond({ id: request.id, params: request.params }) } });
        else reply({ message: { id: request.id, error: { code: -32601, message: "Method not found." } } });
      },
      onMessage(input) { listener = input.listener; },
      onClose(input) { closed = input.listener; },
      close() { closed?.({ reason: "closed" }); },
    };
    closeCurrent = () => closed?.({ reason: "companion restarted" });
    return channel;
  };

  return {
    openChannel, calls, launches,
    /** The companion connection drops (Chrome or companion restart): every grant of that connection is gone. */
    drop() { closeCurrent?.(); },
    stage(input: { tabId: number; fileId: string }) { tabs.get(input.tabId)!.staged.add(input.fileId); },
    resume(input: { tabId: number }) { tabs.get(input.tabId)!.handoff = false; },
  };
}
