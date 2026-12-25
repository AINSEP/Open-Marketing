import { z } from "zod";
import { isAbsolute } from "node:path";
import { browserRefusal } from "@open-marketing/contracts";
import type { BrowserActReceipt, BrowserCapabilities, BrowserCondition, BrowserDriver, BrowserElement, BrowserHandoffRequest, BrowserHandoffState,
  BrowserLookRequest, BrowserLookResult, BrowserTabsRequest, BrowserTabsResult, CallOptions, Outcome } from "@open-marketing/contracts";
import type { McpClientInfo } from "@jini-ai/mcp/federation";
import { planAct, refsOf } from "./actions.js";
import type { ToolCall } from "./actions.js";
import { createAinsepSession } from "./session.js";
import type { AinsepChannelPort, AinsepReply } from "./session.js";
import { findCompanion, type ReadCompanionDiscovery } from "./companion.js";
import { conditionResultSchema, dialogStatusSchema, downloadResultSchema, elementResultSchema, fromRefusal, handoffResultSchema,
  openResultSchema, parse, receiptResultSchema, refusalFor, screenshotResultSchema, snapshotResultSchema, tabIdOf, tabsResultSchema, toElement,
  toReceipt, toSnapshot, toTab } from "./results.js";

/** Owner-entered plugin settings, parsed at the boundary. */
export const ainsepSettingsSchema = z.strictObject({
  companionPath: z.string().max(1024).refine(path => isAbsolute(path) && /[\\/]ainsep\.mjs$/.test(path)).optional(),
  browser: z.enum(["chrome", "chromium", "chrome-for-testing", "firefox"]).default("chrome"),  // AINSEP --browser target
  profile: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/).optional(),            // AINSEP companion alias (`--profile`)
  nodePath: z.string().min(1).max(1024).optional(),                         // Manual Node override; otherwise use the registered Node or the host default
});
export type AinsepSettings = z.infer<typeof ainsepSettingsSchema>;

const handoffReasons = { sign_in: "login", code: "verification", captcha: "verification", payment: "payment", consent: "permission", manual: "manual" } as const;
const optionalNone = { coordinates: false, profiles: false, script: false, devtools: false, dragDrop: false, resize: false, recording: false, batch: false };

/** Clicked popups are never shared with the session, so `popups` is missing everywhere; Firefox 0.6.0 also lacks screenshot,
 * dialog and hover. Uploads take local Media copies or files the user staged; downloads land in the browser's Downloads folder. */
export function ainsepCapabilities(required: { browser: AinsepSettings["browser"] }): BrowserCapabilities {
  const chrome = required.browser !== "firefox";
  return { contract: 1, label: chrome ? "Your Chrome (AINSEP)" : "Your Firefox (AINSEP)",
    missing: chrome ? ["popups"] : ["popups", "screenshot", "dialogs", "hover"], upload: "host_files", stagedUploads: true, uploadsReadBeforeReply: true,
    download: "browser_downloads", approvesActionsItself: true, optional: { ...optionalNone, coordinates: chrome, dragDrop: chrome } };
}

async function launchFor(required: { settings: AinsepSettings; readDiscovery?: ReadCompanionDiscovery }): Promise<{ command: string; args: string[] } | undefined> {
  const { settings } = required;
  const companion = await findCompanion({ override: settings.companionPath, readDiscovery: required.readDiscovery });
  if (!companion) return;
  return { command: settings.nodePath ?? companion.node ?? "node",
    args: [companion.entry, "mcp", "--browser", settings.browser, ...(settings.profile ? ["--profile", settings.profile] : [])] };
}

function ok<T>(required: { value: T }): Outcome<T> { return { ok: true, value: required.value }; }
function originOf(required: { url: string }): string | undefined { return URL.canParse(required.url) ? new URL(required.url).origin : undefined; }
function clampWait(required: { timeoutMs: number }): number { return Math.min(8000, Math.max(50, required.timeoutMs)); }

/** BrowserDriver over the user's real Chrome or Firefox through the AINSEP companion. AINSEP shows its own sidebar approval for every
 * page action (double approval with OM's card is accepted for v1). Construction is inert; the companion starts on first use.
 * @example createBrowserBackend({ openChannel, settings: { companionPath: "/abs/ainsep.mjs", browser: "chrome" } }) */
export function createBrowserBackend(required: { openChannel: AinsepChannelPort; settings: unknown }, optional: { clientInfo?: McpClientInfo; timeoutMs?: number; readDiscovery?: ReadCompanionDiscovery } = {}): BrowserDriver {
  const parsed = ainsepSettingsSchema.safeParse(required.settings);
  const browser = parsed.success ? parsed.data.browser : "chrome";
  const firefox = browser === "firefox";
  const capabilities = ainsepCapabilities({ browser });
  const session = createAinsepSession({ openChannel: required.openChannel, launch: () => parsed.success
    ? launchFor({ settings: parsed.data, readDiscovery: optional.readDiscovery }) : Promise.resolve(undefined),
    clientInfo: optional.clientInfo ?? { name: "open-marketing", version: "1" }, timeoutMs: optional.timeoutMs ?? 110_000 });
  const live = new Map<string, Map<string, BrowserElement>>();   // tabId → refs from the latest snapshot; any action clears them
  const dialogs = new Map<string, { type: "alert" | "confirm" | "prompt" | "beforeunload"; message: string }>();
  const handedOff = new Set<string>();
  const seen = new Map<string, number>();                          // tabId → session generation it was shared in
  const inflight = new Set<AbortController>();
  let snapshots = 0;

  async function send(input: { call: ToolCall }, options?: CallOptions): Promise<{ reply: AinsepReply; stopped: boolean }> {
    const controller = new AbortController();
    const forward = () => controller.abort();
    options?.signal?.addEventListener("abort", forward, { once: true });
    if (options?.signal?.aborted) controller.abort();
    inflight.add(controller);
    try { return { reply: await session.call({ name: input.call.name, args: input.call.args }, { signal: controller.signal }), stopped: controller.signal.aborted }; }
    finally { inflight.delete(controller); options?.signal?.removeEventListener("abort", forward); }
  }

  function forget(input: { tabId: string }): void { live.delete(input.tabId); dialogs.delete(input.tabId); handedOff.delete(input.tabId); }

  /** A grant from an earlier connection is gone after a reconnect: the user must share the tab again. */
  function failure<T>(input: { reply: Exclude<AinsepReply, { ok: true }>; stopped: boolean; tabId?: string }): Outcome<T> {
    if (input.stopped) return browserRefusal({ reason: "stopped" });
    if (input.reply.kind === "lost") return { ok: false, error: { code: "unavailable", message: input.reply.message, retryable: false } };
    if (input.reply.kind === "unavailable") return browserRefusal({ reason: "needs_user", detail: input.reply.message });
    const refusal = refusalFor({ message: input.reply.message });
    if (refusal !== "not_shared") return fromRefusal({ refusal });
    const sharedIn = input.tabId === undefined ? undefined : seen.get(input.tabId);
    if (input.tabId !== undefined) forget({ tabId: input.tabId });
    return sharedIn !== undefined && sharedIn < session.generation({}) ? browserRefusal({ reason: "needs_user", detail: "share the tab again in the AINSEP sidebar" })
      : browserRefusal({ reason: "tab_gone" });
  }

  async function ask<T>(input: { call: ToolCall; schema: z.ZodType<T>; tabId?: string }, options?: CallOptions): Promise<Outcome<{ value: T; image?: { mimeType: string; data: string } }>> {
    const { reply, stopped } = await send({ call: input.call }, options);
    if (!reply.ok) return failure({ reply, stopped, tabId: input.tabId });
    const value = parse({ schema: input.schema, value: reply.value });
    return value.ok ? ok({ value: { value: value.value, image: reply.image } }) : value;
  }

  async function listTabs(options?: CallOptions): Promise<Outcome<BrowserTabsResult>> {
    const listed = await ask({ call: { name: "browser_list_tabs", args: {} }, schema: tabsResultSchema }, options);
    if (!listed.ok) return listed;
    const generation = session.generation({});
    return ok({ value: { tabs: listed.value.value.tabs.map(tab => {
      const tabId = String(tab.tabId);
      seen.set(tabId, generation);
      return toTab({ tab, controller: handedOff.has(tabId) ? "user" : "agent", dialogOpen: dialogs.has(tabId) });
    }) } });
  }

  async function requestShare(input: { origin?: string }, options?: CallOptions): Promise<Outcome<BrowserTabsResult>> {
    const asked = await ask({ call: { name: "browser_request_tab", args: {} }, schema: z.unknown() }, options);
    if (!asked.ok) return asked;
    return browserRefusal({ reason: "needs_user", detail: "share a tab" + (input.origin ? " on " + input.origin : "") + " in the AINSEP sidebar, then list tabs" });
  }

  /** A shared site opens new tabs as children of its tab. Chrome's AINSEP also opens and shares any other page
   * itself (browser_open); Firefox has no browser_open, so there the user shares a tab first. */
  async function openTab(input: { url?: string }, options?: CallOptions): Promise<Outcome<BrowserTabsResult>> {
    const origin = input.url === undefined ? undefined : originOf({ url: input.url });
    if (origin === undefined) return requestShare({}, options);
    const listed = await listTabs(options);
    if (!listed.ok) return listed;
    const parent = listed.value.tabs.find(tab => originOf({ url: tab.url }) === origin);
    if (!parent && firefox) return requestShare({ origin }, options);
    const opened = parent
      ? await ask({ call: { name: "browser_tab", args: { tabId: Number(parent.tabId), action: "open", url: input.url } }, schema: openResultSchema, tabId: parent.tabId }, options)
      : await ask({ call: { name: "browser_open", args: { url: input.url } }, schema: openResultSchema }, options);
    if (!opened.ok) return opened;
    if (!opened.value.value.shared) return browserRefusal({ reason: "needs_user", detail: "share the new tab in the AINSEP sidebar" });
    const created = await listTabs(options);
    const openedTabId = String(opened.value.value.tabId);
    return created.ok ? ok({ value: { tabs: created.value.tabs.map(tab => ({ ...tab, active: tab.tabId === openedTabId })) } }) : created;
  }

  function tabCall(input: { request: Exclude<BrowserTabsRequest, { op: "list" | "open" }>; tabId: number }): ToolCall {
    const { request, tabId } = input;
    switch (request.op) {
      case "switch": return { name: "browser_tab", args: { tabId, action: "focus" } };
      case "close": return { name: "browser_tab", args: { tabId, action: "close" } };
      case "release": return { name: "browser_release_tab", args: { tabId } };
      case "navigate": return { name: "browser_navigate", args: { tabId, url: request.url } };
      case "history": return { name: "browser_history", args: { tabId, direction: request.direction } };
    }
  }

  async function tabs(request: BrowserTabsRequest, options?: CallOptions): Promise<Outcome<BrowserTabsResult>> {
    if (request.op === "list") return listTabs(options);
    if (request.op === "open") return openTab({ url: request.url }, options);
    const tabId = tabIdOf({ tabId: request.tabId });
    if (tabId === undefined) return browserRefusal({ reason: "tab_gone" });
    live.delete(request.tabId);
    const done = await ask({ call: tabCall({ request, tabId }), schema: z.unknown(), tabId: request.tabId }, options);
    if (!done.ok) return done;
    if (request.op === "close" || request.op === "release") forget({ tabId: request.tabId });
    return listTabs(options);
  }

  async function snapshot(input: { tabId: string; native: number; includeText: boolean }, options?: CallOptions): Promise<Outcome<BrowserLookResult>> {
    const read = await ask({ call: { name: "browser_snapshot", args: { tabId: input.native, includeText: input.includeText } }, schema: snapshotResultSchema, tabId: input.tabId }, options);
    if (!read.ok) return read;
    snapshots += 1;
    const result = toSnapshot({ snapshot: read.value.value, snapshotId: input.tabId + "-" + snapshots });
    live.set(input.tabId, new Map(result.fields.map(field => [field.ref, field])));
    return ok({ value: { op: "snapshot", snapshot: result } });
  }

  /** AINSEP's own find only yields refs from the latest snapshot, and only in the main page; matching that snapshot's labels
   * here is equivalent and also covers shared frames. A fresh snapshot is taken when the tab has none. */
  async function find(input: { tabId: string; native: number; query: string; role?: string }, options?: CallOptions): Promise<Outcome<BrowserLookResult>> {
    if (!live.get(input.tabId)?.size) {
      const fresh = await snapshot({ tabId: input.tabId, native: input.native, includeText: false }, options);
      if (!fresh.ok) return fresh;
    }
    const query = input.query.toLowerCase();
    const matches = [...(live.get(input.tabId)?.values() ?? [])].filter(element =>
      element.name.toLowerCase().includes(query) && (input.role === undefined || element.role === input.role)).slice(0, 20);
    return ok({ value: { op: "find", matches } });
  }

  function known(input: { tabId: string; ref: string }): BrowserElement | undefined { return live.get(input.tabId)?.get(input.ref); }

  async function element(input: { tabId: string; native: number; ref: string }, options?: CallOptions): Promise<Outcome<BrowserLookResult>> {
    const entry = known(input);
    if (!entry) return browserRefusal({ reason: "stale_ref" });
    const read = await ask({ call: { name: "browser_element", args: { tabId: input.native, ref: input.ref } }, schema: elementResultSchema, tabId: input.tabId }, options);
    return read.ok ? ok({ value: { op: "element", element: toElement({ read: read.value.value.element, known: entry }) } }) : read;
  }

  async function screenshot(input: { tabId: string; native: number; ref?: string; fullPage: boolean }, options?: CallOptions): Promise<Outcome<BrowserLookResult>> {
    if (firefox) return browserRefusal({ reason: "unsupported", detail: "AINSEP for Firefox has no screenshots" });
    if (input.ref !== undefined && !known({ tabId: input.tabId, ref: input.ref })) return browserRefusal({ reason: "stale_ref" });
    const target = input.fullPage && input.ref === undefined ? { fullPage: true } : input.ref === undefined ? {} : { ref: input.ref };
    const shot = await ask({ call: { name: "browser_screenshot", args: { tabId: input.native, ...target } }, schema: screenshotResultSchema, tabId: input.tabId }, options);
    if (!shot.ok) return shot;
    if (shot.value.image?.mimeType !== "image/jpeg") return { ok: false, error: { code: "protocol_mismatch", message: "AINSEP returned no screenshot image.", retryable: false } };
    const bytes = Uint8Array.from(Buffer.from(shot.value.image.data, "base64"));
    return ok({ value: { op: "screenshot", image: { mime: "image/jpeg", bytes }, ...(shot.value.value.screenshotId ? { screenshotId: shot.value.value.screenshotId } : {}) } });
  }

  function textCall(input: { tabId: number; condition: Extract<BrowserCondition, { kind: "text_present" | "text_absent" }>; waitMs?: number }): ToolCall {
    const { tabId, condition, waitMs } = input;
    if (waitMs === undefined) return { name: "browser_verify", args: { tabId, query: condition.text, condition: condition.kind } };
    return { name: "browser_wait", args: { tabId, query: condition.text, until: condition.kind === "text_present" ? "present" : "absent", timeoutMs: waitMs } };
  }

  function elementCall(input: { tabId: number; condition: Extract<BrowserCondition, { kind: "element" }>; waitMs?: number }): ToolCall {
    const { tabId, condition, waitMs } = input;
    const visibility = condition.state === "visible" || condition.state === "hidden";
    if (waitMs === undefined || !visibility) return { name: "browser_verify", args: { tabId, ref: condition.ref, condition: condition.state } };
    return { name: "browser_wait", args: { tabId, ref: condition.ref, until: condition.state === "visible" ? "present" : "absent", timeoutMs: waitMs } };
  }

  function conditionCall(input: { native: number; condition: Exclude<BrowserCondition, { kind: "url_contains" }>; waitMs?: number }): ToolCall {
    const { native: tabId, condition, waitMs } = input;
    switch (condition.kind) {
      case "text_present": case "text_absent": return textCall({ tabId, condition, waitMs });
      case "value": return { name: "browser_verify", args: { tabId, ref: condition.ref, condition: "value", value: condition.value } };
      case "element": return elementCall({ tabId, condition, waitMs });
    }
  }

  /** wait polls text and visibility in AINSEP (≤8 s); other conditions are checked once. url_contains reads the tab list. */
  async function condition(input: { tabId: string; native: number; condition: BrowserCondition; waitMs?: number }, options?: CallOptions): Promise<Outcome<boolean>> {
    const { condition: check } = input;
    if (check.kind === "url_contains") {
      const listed = await listTabs(options);
      return listed.ok ? ok({ value: listed.value.tabs.some(tab => tab.tabId === input.tabId && tab.url.includes(check.text)) }) : listed;
    }
    if ("ref" in check && !known({ tabId: input.tabId, ref: check.ref })) return browserRefusal({ reason: "stale_ref" });
    const met = await ask({ call: conditionCall({ native: input.native, condition: check, waitMs: input.waitMs }), schema: conditionResultSchema, tabId: input.tabId }, options);
    return met.ok ? ok({ value: met.value.value.conditionMet }) : met;
  }

  async function look(request: BrowserLookRequest, options?: CallOptions): Promise<Outcome<BrowserLookResult>> {
    const native = tabIdOf({ tabId: request.tabId });
    if (native === undefined) return browserRefusal({ reason: "tab_gone" });
    const tab = { tabId: request.tabId, native };
    switch (request.op) {
      case "snapshot": return snapshot({ ...tab, includeText: request.includeText }, options);
      case "find": return find({ ...tab, query: request.query, role: request.role }, options);
      case "element": return element({ ...tab, ref: request.ref }, options);
      case "screenshot": return screenshot({ ...tab, ref: request.ref, fullPage: request.fullPage }, options);
      case "wait": case "verify": return checkOp({ ...tab, request }, options);
      case "scroll": return scroll({ ...tab, request }, options);
    }
  }

  async function checkOp(input: { tabId: string; native: number; request: Extract<BrowserLookRequest, { op: "wait" | "verify" }> }, options?: CallOptions): Promise<Outcome<BrowserLookResult>> {
    const { request } = input;
    const waitMs = request.op === "wait" ? clampWait(request) : undefined;
    const passed = await condition({ tabId: input.tabId, native: input.native, condition: request.op === "wait" ? request.until : request.condition, waitMs }, options);
    return passed.ok ? ok({ value: { op: request.op, passed: passed.value } }) : passed;
  }

  async function scroll(input: { tabId: string; native: number; request: Extract<BrowserLookRequest, { op: "scroll" }> }, options?: CallOptions): Promise<Outcome<BrowserLookResult>> {
    const { request } = input;
    if (request.ref !== undefined && !known({ tabId: input.tabId, ref: request.ref })) return browserRefusal({ reason: "stale_ref" });
    const args = { tabId: input.native, direction: request.direction, pixels: Math.min(2000, request.pixels), ...(request.ref === undefined ? {} : { ref: request.ref }) };
    const scrolled = await ask({ call: { name: "browser_scroll", args }, schema: z.unknown(), tabId: input.tabId }, options);
    return scrolled.ok ? ok({ value: { op: "scroll" } }) : scrolled;
  }

  /** A dialog opened by the action is read back so the core sees it; the tab then refuses other actions until it is handled. */
  async function dialogReceipt(input: { tabId: string; native: number }, options?: CallOptions): Promise<Outcome<BrowserActReceipt>> {
    const status = await ask({ call: { name: "browser_dialog", args: { tabId: input.native, action: "status" } }, schema: dialogStatusSchema, tabId: input.tabId }, options);
    const dialog = status.ok ? status.value.value.dialog : null;
    if (!dialog || dialog.type === "unshared") return ok({ value: { status: "unknown", observed: { navigated: false } } });
    const observed = { type: dialog.type, message: dialog.message };
    dialogs.set(input.tabId, observed);
    return ok({ value: { status: "sent", observed: { navigated: false, dialog: observed } } });
  }

  async function receipt(input: { tabId: string; native: number; call: ToolCall; value: unknown }, options?: CallOptions): Promise<Outcome<BrowserActReceipt>> {
    const result = parse({ schema: receiptResultSchema, value: input.value });
    if (!result.ok) return ok({ value: { status: "unknown", observed: { navigated: false } } });
    if (result.value.requiresDialog) return dialogReceipt(input, options);
    if (result.value.complete === false && !result.value.entries?.length && result.value.error) return failure({ reply: { ok: false, kind: "refused", message: result.value.error }, stopped: false, tabId: input.tabId });
    if (input.call.name === "browser_dialog") dialogs.delete(input.tabId);
    const saved = input.call.name === "browser_download" && downloadResultSchema.safeParse(input.value);
    if (saved && saved.success) {
      const name = (saved.data.filename.split(/[\\/]/).pop() ?? "").slice(0, 255);
      return ok({ value: toReceipt({ result: { complete: true }, observed: { download: { name, bytes: saved.data.bytes } } }) });
    }
    return ok({ value: toReceipt({ result: result.value }) });
  }

  async function act(input: Parameters<BrowserDriver["act"]>[0], options?: CallOptions): Promise<Outcome<BrowserActReceipt>> {
    const native = tabIdOf({ tabId: input.tabId });
    if (native === undefined) return browserRefusal({ reason: "tab_gone" });
    if (dialogs.has(input.tabId) && input.action.kind !== "dialog") return browserRefusal({ reason: "dialog_open" });
    if (refsOf({ action: input.action }).some(ref => !known({ tabId: input.tabId, ref }))) return browserRefusal({ reason: "stale_ref" });
    const planned = planAct({ action: input.action, localFiles: input.localFiles, context: { tabId: native, firefox } });
    if (!planned.ok) return planned;
    live.delete(input.tabId);
    if (planned.value.armDialog) await send({ call: { name: "browser_dialog", args: { tabId: native, action: "watch" } } }, options);
    const { reply, stopped } = await send({ call: planned.value }, options);
    if (reply.ok) return receipt({ tabId: input.tabId, native, call: planned.value, value: reply.value }, options);
    return reply.kind === "lost" ? ok({ value: { status: "unknown", observed: { navigated: false } } }) : failure({ reply, stopped, tabId: input.tabId });
  }

  async function handoff(request: BrowserHandoffRequest, options?: CallOptions): Promise<Outcome<BrowserHandoffState>> {
    const native = tabIdOf({ tabId: request.tabId });
    if (native === undefined) return browserRefusal({ reason: "tab_gone" });
    const args = request.op === "request"
      ? { tabId: native, action: "request", reason: handoffReasons[request.reason], ...(request.instructions ? { instructions: request.instructions } : {}) }
      : { tabId: native, action: "status" };
    const state = await ask({ call: { name: "browser_handoff", args }, schema: handoffResultSchema, tabId: request.tabId }, options);
    if (!state.ok) return state;
    if (state.value.value.status === "waiting_for_user") {
      if (request.op === "resume") return browserRefusal({ reason: "needs_user", detail: "the user chooses Resume in the AINSEP sidebar" });
      handedOff.add(request.tabId);
      live.delete(request.tabId);
      return ok({ value: { tabId: request.tabId, state: "waiting_for_user" } });
    }
    const resumed = handedOff.delete(request.tabId);
    return ok({ value: { tabId: request.tabId, state: resumed ? "resumed" : "agent" } });
  }

  /** Aborting sends MCP cancellation, so a pending AINSEP sidebar approval is declined; tabs stay shared. */
  async function stop(): Promise<Outcome<void>> {
    for (const controller of inflight) controller.abort();
    live.clear();
    return ok({ value: undefined });
  }

  return {
    capabilities: () => capabilities,
    tabs, look, act, handoff, stop: () => stop(),
    async dispose() { await stop(); await session.close({}); },
  };
}
