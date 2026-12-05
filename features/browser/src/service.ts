import { browserRefusal } from "@open-marketing/contracts";
import type { BrowserDriver, BrowserElement, BrowserHandoffRequest,
  BrowserHandoffState, BrowserLookRequest, BrowserLookResult, BrowserTab, BrowserTabsRequest, BrowserTabsResult, CallContext, CallOptions, Outcome } from "@open-marketing/contracts";
import type { BrowserAuditPort, BrowserBackendsPort, BrowserDigest, BrowserFilesPort, BrowserSettingsPort } from "./ports.js";
import { isSecretField, maskOutline, originOf, pageLabel, sensitiveRefs, siteAccess, siteAllows, supports, unattendedAllows, untrusted } from "./rules.js";
import type { UntrustedText } from "./rules.js";
import type { BrowserSettings, BrowserSiteMode } from "./schemas.js";
import { createBrowserActions, type TabState, type Target } from "./actions.js";
import { createPostingAccounts, type PostingAccountsPort } from "./posting-account.js";

export type BrowserServiceDeps = { postingAccounts: PostingAccountsPort; backends: BrowserBackendsPort; settings: BrowserSettingsPort; audit: BrowserAuditPort; files: BrowserFilesPort; digest: BrowserDigest };
export type BrowserElementView = BrowserElement & { readonly secret: boolean };
export type BrowserLookView =
  | { readonly op: "snapshot"; readonly snapshotId: string; readonly url: string; readonly title: UntrustedText; readonly outline: UntrustedText;
      readonly text?: UntrustedText; readonly fields: readonly BrowserElementView[]; readonly frames: readonly { origin: string; shared: boolean }[]; readonly truncated: boolean }
  | { readonly op: "find"; readonly matches: readonly BrowserElementView[] }
  | { readonly op: "element"; readonly element: BrowserElementView }
  | { readonly op: "screenshot"; readonly mediaId: string; readonly mime: "image/jpeg" | "image/png"; readonly screenshotId?: string }
  | { readonly op: "wait" | "verify"; readonly passed: boolean }
  | { readonly op: "scroll" };
export type BrowserState = { readonly settings: BrowserSettings; readonly tabs: readonly { tabId: string; origin: string | null; controller: "agent" | "user" }[] };
type Session = { settings: BrowserSettings; driver: BrowserDriver; backendId: string };
type CaptureInput = Parameters<NonNullable<BrowserDriver["captureCredential"]>>[0] & { context: CallContext };

function ok<T>(required: { value: T }): Outcome<T> { return { ok: true, value: required.value }; }
const noBackend: Outcome<never> = { ok: false, error: { code: "unavailable", message: "browser.no_backend: pick a browser in Settings → Browser", retryable: false } };
const ownerOnly: Outcome<never> = { ok: false, error: { code: "forbidden", message: "browser.owner_only", retryable: false } };

/** The one safety wrapper around every backend: Stop-all latch, cron read-only, site rules, secret masking,
 * untrusted-text envelopes, commit classification and audit before/after. All state lives in this closure. */
export function createBrowserService(required: BrowserServiceDeps) {
  const tabs = new Map<string, TabState>();
  const inFlight = new Set<AbortController>();
  const postingAccounts = createPostingAccounts({ store: required.postingAccounts });
  const { act, checkCommit, commit, refuseSecretProbe } = createBrowserActions({ ...required, postingAccounts, tabs, guarded, openTarget });

  /** Every call gets its own AbortController so Stop-all can abort it. */
  async function guarded<T>(input: { work: (options: CallOptions) => Promise<Outcome<T>> }, options: CallOptions = {}): Promise<Outcome<T>> {
    const controller = new AbortController();
    inFlight.add(controller);
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    try { return await input.work({ signal }); } finally { inFlight.delete(controller); }
  }

  async function open(input: { context: CallContext }, options: CallOptions): Promise<Outcome<Session>> {
    const settings = await required.settings.get({ context: input.context }, options);
    if (!settings.ok) return settings;
    if (settings.value.stopped) return browserRefusal({ reason: "stopped" });
    const backendId = settings.value.backendPluginId;
    if (!backendId) return noBackend;
    const driver = await required.backends.resolve({ context: input.context, backendId }, options);
    return driver.ok ? ok({ value: { settings: settings.value, driver: driver.value, backendId } }) : driver;
  }

  function target(input: { session: Session; tabId: string; write: boolean }): Outcome<Target> {
    const tab = tabs.get(input.tabId);
    if (!tab || tab.backendId !== input.session.backendId) return browserRefusal({ reason: "tab_gone", detail: "list tabs again" });
    if (input.write && tab.controller === "user") return browserRefusal({ reason: "needs_user", detail: "the user has control of this tab" });
    if (!siteAllows({ access: siteAccess({ settings: input.session.settings, origin: tab.origin }), write: input.write })) return browserRefusal({ reason: "site_blocked" });
    return ok({ value: { ...input.session, tabId: input.tabId, tab } });
  }

  async function openTarget(input: { context: CallContext; tabId: string; write: boolean }, options: CallOptions): Promise<Outcome<Target>> {
    const session = await open(input, options);
    return session.ok ? target({ session: session.value, tabId: input.tabId, write: input.write }) : session;
  }

  /** Handoff survives navigation (sign-in redirects); masks and dialogs survive only on the same site. */
  function tabState(input: { backendId: string; tab: BrowserTab }): TabState {
    const known = tabs.get(input.tab.tabId);
    if (known?.backendId !== input.backendId) return { backendId: input.backendId, origin: originOf({ url: input.tab.url }), controller: input.tab.controller, sensitive: new Set() };
    const origin = originOf({ url: input.tab.url });
    const controller = known.controller === "user" ? "user" : input.tab.controller;
    return known.origin === origin ? { ...known, controller } : { backendId: input.backendId, origin, controller, sensitive: new Set() };
  }

  function syncTabs(input: { backendId: string; list: readonly BrowserTab[] }): void {
    const listed = new Set(input.list.map(tab => tab.tabId));
    for (const [tabId, tab] of tabs) if (tab.backendId === input.backendId && !listed.has(tabId)) tabs.delete(tabId);
    for (const tab of input.list) tabs.set(tab.tabId, tabState({ backendId: input.backendId, tab }));
  }

  function tabsGate(input: { session: Session; request: BrowserTabsRequest }): Outcome<void> {
    const { request } = input;
    const url = "url" in request ? request.url : undefined;
    if (url && !siteAllows({ access: siteAccess({ settings: input.session.settings, origin: originOf({ url }) }), write: false })) return browserRefusal({ reason: "site_blocked" });
    if (!("tabId" in request)) return ok({ value: undefined });
    const known = target({ session: input.session, tabId: request.tabId, write: false });
    if (!known.ok) return known;
    const moves = request.op === "navigate" || request.op === "history" || request.op === "close";
    return moves && known.value.tab.controller === "user" ? browserRefusal({ reason: "needs_user", detail: "the user has control of this tab" }) : ok({ value: undefined });
  }

  /** Tabs and navigation (read policy; crons may list/open/navigate/history). */
  function tabsOp(input: { context: CallContext; request: BrowserTabsRequest }, options?: CallOptions): Promise<Outcome<BrowserTabsResult>> {
    if (!unattendedAllows({ context: input.context, tool: "tabs", op: input.request.op })) return Promise.resolve(browserRefusal({ reason: "attended_only" }));
    return guarded({ work: async call => {
      const session = await open(input, call);
      if (!session.ok) return session;
      const gate = tabsGate({ session: session.value, request: input.request });
      if (!gate.ok) return gate;
      const result = await session.value.driver.tabs(input.request, call);
      if (result.ok) syncTabs({ backendId: session.value.backendId, list: result.value.tabs });
      return result;
    } }, options);
  }

  function elementView(input: { element: BrowserElement }): BrowserElementView {
    const { fieldId, fieldName, name, ...element } = input.element;
    return { ...element, name: pageLabel({ raw: name }),
      ...(fieldId === undefined ? {} : { fieldId: pageLabel({ raw: fieldId }) }),
      ...(fieldName === undefined ? {} : { fieldName: pageLabel({ raw: fieldName }) }),
      secret: isSecretField({ element: input.element }) };
  }

  function snapshotView(input: { target: Target; result: Extract<BrowserLookResult, { op: "snapshot" }> }): Outcome<BrowserLookView> {
    const snapshot = input.result.snapshot;
    const origin = originOf({ url: snapshot.url });
    if (!siteAllows({ access: siteAccess({ settings: input.target.settings, origin }), write: false })) return browserRefusal({ reason: "site_blocked" });
    const from = origin ?? "unknown";
    input.target.tab.origin = origin;
    input.target.tab.sensitive = new Set(sensitiveRefs({ fields: snapshot.fields }));
    const masked = maskOutline({ outline: snapshot.outline, fields: snapshot.fields });
    return ok({ value: { op: "snapshot", snapshotId: snapshot.snapshotId, url: untrusted({ origin: from, text: snapshot.url }, { maxLength: 2048 }).text, title: untrusted({ origin: from, text: snapshot.title }, { maxLength: 512 }),
      outline: untrusted({ origin: from, text: masked.outline }, { maxLength: 40960 }),
      ...(snapshot.text === undefined ? {} : { text: untrusted({ origin: from, text: snapshot.text }) }),
      fields: snapshot.fields.map(element => elementView({ element })), frames: snapshot.frames, truncated: snapshot.truncated } });
  }

  async function lookView(input: { context: CallContext; target: Target; result: BrowserLookResult }, options: CallOptions): Promise<Outcome<BrowserLookView>> {
    const { result } = input;
    switch (result.op) {
      case "snapshot": return snapshotView({ target: input.target, result });
      case "find": return ok({ value: { op: "find", matches: result.matches.map(element => elementView({ element })) } });
      case "element": return ok({ value: { op: "element", element: elementView({ element: result.element }) } });
      case "screenshot": {
        const saved = await required.files.save({ context: input.context, name: "browser-screenshot", mime: result.image.mime, bytes: result.image.bytes }, options);
        return saved.ok ? ok({ value: { op: "screenshot", mediaId: saved.value.mediaId, mime: result.image.mime, screenshotId: result.screenshotId } }) : saved;
      }
      default: return ok({ value: result });
    }
  }

  /** Reads (read policy). Screenshots always mask the secret fields seen in the last snapshot. */
  function look(input: { context: CallContext; request: BrowserLookRequest }, options?: CallOptions): Promise<Outcome<BrowserLookView>> {
    return guarded({ work: async call => {
      const opened = await openTarget({ context: input.context, tabId: input.request.tabId, write: false }, call);
      if (!opened.ok) return opened;
      if (!supports({ capabilities: opened.value.driver.capabilities({}), kind: input.request.op })) return browserRefusal({ reason: "unsupported" });
      const probe = await refuseSecretProbe({ target: opened.value, request: input.request }, call);
      if (!probe.ok) return probe;
      const request = input.request.op === "screenshot" ? { ...input.request, mask: [...new Set([...input.request.mask, ...opened.value.tab.sensitive])].slice(0, 64) } : input.request;
      const result = await opened.value.driver.look(request, call);
      return result.ok ? lookView({ context: input.context, target: opened.value, result: result.value }, call) : result;
    } }, options);
  }

  async function captureTarget(input: Pick<CaptureInput, "context" | "tabId" | "origin">, options: CallOptions): Promise<Outcome<Target>> {
    if (input.context.principal.kind === "service") return browserRefusal({ reason: "attended_only" });
    const opened = await openTarget({ ...input, write: true }, options);
    if (!opened.ok) return opened;
    if (!opened.value.driver.captureCredential) return browserRefusal({ reason: "unsupported" });
    if (!siteAllows({ access: siteAccess({ settings: opened.value.settings, origin: input.origin }), write: true })) return browserRefusal({ reason: "site_blocked" });
    return opened;
  }

  /** Check browser authority without reading any page element before approval. */
  function checkCredentialCapture(input: Pick<CaptureInput, "context" | "tabId" | "origin">, options?: CallOptions): Promise<Outcome<void>> {
    return guarded({ work: async call => {
      const opened = await captureTarget(input, call);
      return opened.ok ? ok({ value: undefined }) : opened;
    } }, options);
  }

  /** Host-only capture under the same Stop, site, and tab ownership checks as browser writes. */
  function captureCredential({ context, ...request }: CaptureInput, options?: CallOptions): Promise<Outcome<void>> {
    return guarded({ work: async call => {
      const opened = await captureTarget({ context, ...request }, call);
      return opened.ok ? opened.value.driver.captureCredential!(request, call) : opened;
    } }, options);
  }

  function handoffRefusal(input: { context: CallContext; request: BrowserHandoffRequest }): Outcome<never> | null {
    if (input.context.principal.kind === "service") return browserRefusal({ reason: "attended_only" });
    return input.request.op === "resume" && input.context.principal.kind !== "owner" ? ownerOnly : null;
  }

  /** Hands a tab to the user (sign-in, codes, payments) and back. Resume is the owner's route only. */
  function handoff(input: { context: CallContext; request: BrowserHandoffRequest }, options?: CallOptions): Promise<Outcome<BrowserHandoffState>> {
    const refused = handoffRefusal(input);
    if (refused) return Promise.resolve(refused);
    return guarded({ work: async call => {
      const opened = await openTarget({ context: input.context, tabId: input.request.tabId, write: false }, call);
      if (!opened.ok) return opened;
      if (!supports({ capabilities: opened.value.driver.capabilities({}), kind: "handoff" })) return browserRefusal({ reason: "unsupported" });
      const result = await opened.value.driver.handoff(input.request, call);
      if (result.ok) opened.value.tab.controller = result.value.state === "waiting_for_user" ? "user" : "agent";
      return result;
    } }, options);
  }

  /** Stop-all: persist the latch, abort in-flight calls, stop every backend that owns a tab. No card; idempotent. */
  async function stopAll(input: { context: CallContext }, options?: CallOptions): Promise<Outcome<void>> {
    const current = await required.settings.get({ context: input.context }, options);
    if (!current.ok) return current;
    const saved = await required.settings.set({ context: input.context, value: { ...current.value, stopped: true } }, options);
    for (const controller of inFlight) controller.abort();
    for (const backendId of new Set([...tabs.values()].map(tab => tab.backendId))) {
      const resolved = await required.backends.resolve({ context: input.context, backendId }, options);
      if (resolved.ok) await resolved.value.stop({});
    }
    return saved;
  }

  async function updateSettings(input: { context: CallContext; change: (value: BrowserSettings) => Outcome<BrowserSettings> }, options?: CallOptions): Promise<Outcome<BrowserSettings>> {
    if (input.context.principal.kind !== "owner") return ownerOnly;
    const current = await required.settings.get({ context: input.context }, options);
    const next = current.ok ? input.change(current.value) : current;
    if (!next.ok) return next;
    const saved = await required.settings.set({ context: input.context, value: next.value }, options);
    return saved.ok ? next : saved;
  }

  /** Owner only: clears the Stop-all latch. */
  function resume(input: { context: CallContext }, options?: CallOptions): Promise<Outcome<BrowserSettings>> {
    return updateSettings({ context: input.context, change: value => ok({ value: { ...value, stopped: false } }) }, options);
  }

  /** Owner only: `allow` removes the rule; at most 500 rules. */
  function setSite(input: { context: CallContext; url: string; mode: BrowserSiteMode | "allow" }, options?: CallOptions): Promise<Outcome<BrowserSettings>> {
    const origin = originOf({ url: input.url });
    if (!origin) return Promise.resolve({ ok: false, error: { code: "invalid_input", message: "browser.site must be an http(s) URL", retryable: false } });
    return updateSettings({ context: input.context, change: value => {
      const { [origin]: _previous, ...rest } = value.sites;
      const sites = input.mode === "allow" ? rest : { ...rest, [origin]: input.mode };
      return Object.keys(sites).length > 500 ? { ok: false, error: { code: "limit_exceeded", message: "browser.sites: at most 500 rules", retryable: false } } : ok({ value: { ...value, sites } });
    } }, options);
  }

  async function state(input: { context: CallContext }, options?: CallOptions): Promise<Outcome<BrowserState>> {
    const settings = await required.settings.get({ context: input.context }, options);
    if (!settings.ok) return settings;
    return ok({ value: { settings: settings.value, tabs: [...tabs].map(([tabId, tab]) => ({ tabId, origin: tab.origin, controller: tab.controller })) } });
  }

  /** Aborts in-flight calls and forgets tabs; drivers belong to the backends port. */
  function dispose(_required: Record<string, never>): void {
    for (const controller of inFlight) controller.abort();
    tabs.clear();
  }

  return { tabs: tabsOp, look, act, checkCommit, commit, checkCredentialCapture, captureCredential, handoff, stopAll, resume, setSite, state, dispose, postingAccounts };
}

export type BrowserService = ReturnType<typeof createBrowserService>;
