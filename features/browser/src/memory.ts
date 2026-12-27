import { browserRefusal } from "@open-marketing/contracts";
import type { BrowserAction, BrowserActReceipt, BrowserCapabilities, BrowserCondition, BrowserDriver, BrowserElement, BrowserLookRequest,
  BrowserLookResult, BrowserRefusal, BrowserTab, CallContext, Outcome } from "@open-marketing/contracts";
import type { BrowserSettingsPort } from "./ports.js";
import { browserSettingsSchema, defaultBrowserSettings } from "./schemas.js";
import type { BrowserSettings } from "./schemas.js";

/** Element refs are plain names here; the driver exposes them as `<generation>.<name>` so any action or new snapshot makes them stale. */
/** `values` pre-fill fields by element ref; the outline prints values inline like real aria snapshots do. */
export type FakePage = { url: string; title: string; text: string; elements: BrowserElement[]; values?: Record<string, string>;
  onClick?: Record<string, { navigate?: string; dialog?: string; popup?: string; download?: string }> };
export type MemoryBrowserFault = BrowserRefusal | "unknown_receipt";
type FakeTab = { page: FakePage; generation: number; values: Map<string, string>; checked: Set<string>; dialog?: string; controller: "agent" | "user"; openerTabId?: string };

const fullCapabilities: BrowserCapabilities = { contract: 1, label: "Memory browser", missing: [], upload: "host_files", download: "host_folder",
  approvesActionsItself: false, optional: { coordinates: true, profiles: false, script: true, devtools: false, dragDrop: true, resize: true, recording: false, batch: false } };
function ok<T>(required: { value: T }): Outcome<T> { return { ok: true, value: required.value }; }
const sent = (observed: Partial<BrowserActReceipt["observed"]> = {}): BrowserActReceipt => ({ status: "sent", observed: { navigated: false, ...observed } });

function outlineLine(required: { tab: { generation: number; values: Map<string, string> }; element: BrowserElement }): string {
  const { tab, element } = required;
  const value = tab.values.get(element.ref);
  return `- ${element.role} "${element.name}" [ref=${tab.generation}.${element.ref}]` + (value === undefined ? "" : ": " + value);
}

function blankPage(required: { url: string }): FakePage { return { url: required.url, title: "", text: "", elements: [] }; }

function conditionHolds(required: { tab: FakeTab; condition: BrowserCondition; find: (required: { ref: string }) => BrowserElement | undefined }): boolean {
  const { tab, condition } = required;
  switch (condition.kind) {
    case "text_present": return tab.page.text.includes(condition.text);
    case "text_absent": return !tab.page.text.includes(condition.text);
    case "url_contains": return tab.page.url.includes(condition.text);
    case "value": return tab.values.get(required.find({ ref: condition.ref })?.ref ?? "") === condition.value;
    case "element": return elementState({ tab, element: required.find({ ref: condition.ref }), state: condition.state });
  }
}

function elementState(required: { tab: FakeTab; element?: BrowserElement; state: Extract<BrowserCondition, { kind: "element" }>["state"] }): boolean {
  const { element, state } = required;
  if (!element) return state === "hidden";
  const checked = required.tab.checked.has(element.ref);
  const facts: Record<typeof state, boolean> = { visible: true, hidden: false, enabled: !element.disabled, disabled: element.disabled, checked, unchecked: !checked };
  return facts[state];
}

/** Scriptable in-memory backend for service tests and the shared driver suite. `failNext` injects one fault. */
export function createMemoryBrowserDriver(required: { pages: Record<string, FakePage> }, optional: { capabilities?: Partial<BrowserCapabilities> } = {}) {
  const tabs = new Map<string, FakeTab>();
  const calls: string[] = [];
  const capabilities: BrowserCapabilities = { ...fullCapabilities, ...optional.capabilities };
  let nextTab = 0;
  let fault: MemoryBrowserFault | undefined;

  function takeFault(): Outcome<never> | null {
    const current = fault;
    if (!current || current === "unknown_receipt") return null;
    fault = undefined;
    return browserRefusal({ reason: current });
  }
  function pageFor(input: { url: string }): FakePage { return structuredClone(required.pages[input.url] ?? blankPage(input)); }
  function newTab(input: { url?: string; openerTabId?: string }): string {
    const tabId = "t" + ++nextTab;
    const page = pageFor({ url: input.url ?? "about:blank" });
    tabs.set(tabId, { page, generation: 1, values: new Map(Object.entries(page.values ?? {})), checked: new Set(), controller: "agent", openerTabId: input.openerTabId });
    return tabId;
  }
  function find(input: { tab: FakeTab; ref: string }): BrowserElement | undefined {
    const [generation, name] = input.ref.split(".");
    return Number(generation) === input.tab.generation ? input.tab.page.elements.find(e => e.ref === name) : undefined;
  }
  function exposed(input: { tab: FakeTab; element: BrowserElement }): BrowserElement { return { ...input.element, ref: input.tab.generation + "." + input.element.ref }; }
  function listing(): BrowserTab[] {
    return [...tabs].map(([tabId, t]) => ({ tabId, url: t.page.url, title: t.page.title, active: tabId === "t" + nextTab, openerTabId: t.openerTabId, controller: t.controller, dialogOpen: t.dialog !== undefined }));
  }
  function navigate(input: { tab: FakeTab; url: string }): void { input.tab.page = pageFor({ url: input.url }); input.tab.values = new Map(Object.entries(input.tab.page.values ?? {})); input.tab.checked.clear(); }

  function tabsOp(input: Parameters<BrowserDriver["tabs"]>[0]): Outcome<void> {
    if (input.op === "list") return ok({ value: undefined });
    if (input.op === "open") { newTab({ url: input.url }); return ok({ value: undefined }); }
    const tab = tabs.get(input.tabId);
    if (!tab) return browserRefusal({ reason: "tab_gone" });
    if (input.op === "close" || input.op === "release") tabs.delete(input.tabId);
    if (input.op === "navigate") navigate({ tab, url: input.url });
    tab.generation += input.op === "switch" ? 0 : 1;
    return ok({ value: undefined });
  }

  function lookOp(input: { tab: FakeTab; request: BrowserLookRequest }): Outcome<BrowserLookResult> {
    const { tab, request } = input;
    const resolve = (lookup: { ref: string }) => find({ tab, ref: lookup.ref });
    switch (request.op) {
      case "snapshot": tab.generation += 1; return ok({ value: { op: "snapshot", snapshot: { snapshotId: "s" + tab.generation, url: tab.page.url, title: tab.page.title, truncated: false, frames: [],
        outline: tab.page.elements.map(e => outlineLine({ tab, element: e })).join("\n"), text: request.includeText ? tab.page.text : undefined,
        fields: tab.page.elements.map(element => exposed({ tab, element })) } } });
      case "find": return ok({ value: { op: "find", matches: tab.page.elements.filter(e => e.name.toLowerCase().includes(request.query.toLowerCase()) && (!request.role || e.role === request.role)).map(element => exposed({ tab, element })) } });
      case "element": { const element = resolve({ ref: request.ref }); return element ? ok({ value: { op: "element", element: exposed({ tab, element }) } }) : browserRefusal({ reason: "stale_ref" }); }
      case "screenshot": return ok({ value: { op: "screenshot", image: { mime: "image/png", bytes: new Uint8Array([137, 80, 78, 71]) }, screenshotId: "shot-" + tab.generation } });
      case "wait": case "verify": return ok({ value: { op: request.op, passed: conditionHolds({ tab, condition: request.op === "wait" ? request.until : request.condition, find: resolve }) } });
      case "scroll": return ok({ value: { op: "scroll" } });
    }
  }

  function click(input: { tabId: string; tab: FakeTab; name: string }): BrowserActReceipt {
    const effect = input.tab.page.onClick?.[input.name] ?? {};
    if (effect.navigate) navigate({ tab: input.tab, url: effect.navigate });
    if (effect.dialog) input.tab.dialog = effect.dialog;
    const newTabId = effect.popup ? newTab({ url: effect.popup, openerTabId: input.tabId }) : undefined;
    const download = effect.download ? { name: effect.download, bytes: 1 } : undefined;
    const dialog = effect.dialog ? { type: "confirm" as const, message: effect.dialog } : undefined;
    // As the real drivers do, leave out what did not happen: a receipt is JSON.
    return sent({ navigated: Boolean(effect.navigate), ...(effect.navigate ? { url: effect.navigate } : {}), ...(newTabId ? { newTabId } : {}),
      ...(dialog ? { dialog } : {}), ...(download ? { download } : {}) });
  }

  function fill(input: { tab: FakeTab; element: BrowserElement; action: BrowserAction }): void {
    const { action, tab, element } = input;
    if (action.kind === "type") tab.values.set(element.ref, action.text);
    if (action.kind === "select") tab.values.set(element.ref, action.label);
    if (action.kind === "check" && action.checked) tab.checked.add(element.ref);
    if (action.kind === "check" && !action.checked) tab.checked.delete(element.ref);
  }

  function fillForm(input: { tab: FakeTab; fields: Extract<BrowserAction, { kind: "fill_form" }>["fields"] }): Outcome<BrowserActReceipt> {
    for (const field of input.fields) {
      const element = find({ tab: input.tab, ref: field.ref });
      if (!element) return browserRefusal({ reason: "stale_ref" });
      if (field.text !== undefined) input.tab.values.set(element.ref, field.text);
      if (field.label !== undefined) input.tab.values.set(element.ref, field.label);
      if (field.checked) input.tab.checked.add(element.ref);
    }
    return ok({ value: sent() });
  }

  function targeted(input: { tabId: string; tab: FakeTab; action: BrowserAction; ref: string; localFiles?: readonly string[] }): Outcome<BrowserActReceipt> {
    const element = find({ tab: input.tab, ref: input.ref });
    if (!element) return browserRefusal({ reason: "stale_ref" });
    if (input.action.kind === "click" || (input.action.kind === "press" && input.action.key === "Enter")) return ok({ value: click({ tabId: input.tabId, tab: input.tab, name: element.ref }) });
    if (input.action.kind === "upload" && input.localFiles?.length !== input.action.files.length) return browserRefusal({ reason: "unsupported", detail: "one local file per upload" });
    fill({ tab: input.tab, element, action: input.action });
    return ok({ value: sent() });
  }

  function actOp(input: { tabId: string; tab: FakeTab; action: BrowserAction; localFiles?: readonly string[] }): Outcome<BrowserActReceipt> {
    const { action, tab } = input;
    if (tab.dialog !== undefined && action.kind !== "dialog") return browserRefusal({ reason: "dialog_open" });
    if (action.kind === "dialog") { tab.dialog = undefined; return ok({ value: sent() }); }
    if (action.kind === "fill_form") return fillForm({ tab, fields: action.fields });
    if (action.kind === "download" && action.url) return ok({ value: sent({ download: { name: action.url.split("/").pop() || "download", bytes: 1 } }) });
    const ref = "ref" in action ? action.ref : undefined;
    return ref ? targeted({ ...input, ref }) : ok({ value: sent() });
  }

  const driver: BrowserDriver = {
    capabilities: () => capabilities,
    async tabs(input) {
      calls.push("tabs:" + input.op);
      const failed = takeFault() ?? tabsOp(input);
      return failed.ok ? ok({ value: { tabs: listing() } }) : failed;
    },
    async look(input) {
      calls.push("look:" + input.op);
      const tab = tabs.get(input.tabId);
      return takeFault() ?? (tab ? lookOp({ tab, request: input }) : browserRefusal({ reason: "tab_gone" }));
    },
    async act(input) {
      calls.push("act:" + input.action.kind);
      if (fault === "unknown_receipt") { fault = undefined; return ok({ value: { status: "unknown", observed: { navigated: false } } }); }
      const tab = tabs.get(input.tabId);
      const result = takeFault() ?? (tab ? actOp({ ...input, tab }) : browserRefusal({ reason: "tab_gone" }));
      if (tab && result.ok) tab.generation += 1;
      return result;
    },
    async handoff(input) {
      calls.push("handoff:" + input.op);
      const tab = tabs.get(input.tabId);
      if (!tab) return takeFault() ?? browserRefusal({ reason: "tab_gone" });
      if (input.op !== "status") tab.controller = input.op === "request" ? "user" : "agent";
      return takeFault() ?? ok({ value: { tabId: input.tabId, state: tab.controller === "user" ? "waiting_for_user" : input.op === "resume" ? "resumed" : "agent" } });
    },
    async stop() {
      calls.push("stop");
      for (const tab of tabs.values()) tab.generation += 1;
      return ok({ value: undefined });
    },
    async dispose() { tabs.clear(); },
  };
  /** Next call (tabs/look/act/handoff) fails with this refusal, or act returns an `unknown` receipt. */
  function failNext(input: { reason: MemoryBrowserFault }): void { fault = input.reason; }
  /** Simulates a page-opened dialog (alert/confirm) on a tab. */
  function openDialog(input: { tabId: string; message: string }): void { const tab = tabs.get(input.tabId); if (tab) tab.dialog = input.message; }
  return Object.assign(driver, { calls, failNext, openDialog });
}
export type MemoryBrowserDriver = ReturnType<typeof createMemoryBrowserDriver>;

function settingsScopeKey(input: { context: CallContext }): string {
  const { ownerId, workspaceId } = input.context.scope;
  return JSON.stringify([ownerId, workspaceId]);
}

/** In-memory `browser` settings keyed by owner and workspace, with optional fixture defaults.
 * The `current` fixture accessor returns the last successful write or the initial defaults. */
export function createMemoryBrowserSettings(optional: { value?: BrowserSettings } = {}): BrowserSettingsPort & { readonly current: () => BrowserSettings } {
  const defaults = structuredClone(optional.value ?? defaultBrowserSettings);
  const values = new Map<string, BrowserSettings>();
  let lastWritten = defaults;
  return {
    current: () => structuredClone(lastWritten),
    async get(input) { return ok({ value: structuredClone(values.get(settingsScopeKey(input)) ?? defaults) }); },
    async set(input) {
      const parsed = browserSettingsSchema.safeParse(input.value);
      if (!parsed.success) return { ok: false, error: { code: "invalid_input", message: "browser settings are invalid", retryable: false } };
      lastWritten = structuredClone(parsed.data);
      values.set(settingsScopeKey(input), lastWritten);
      return ok({ value: undefined });
    },
  };
}
