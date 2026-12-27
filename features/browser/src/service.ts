import { browserRecentSitesSchema, browserRefusal } from "@open-marketing/contracts";
import type { BrowserDriver, BrowserElement, BrowserHandoffRequest,
  BrowserHandoffState, BrowserLookRequest, BrowserLookResult, BrowserTabsRequest, BrowserTabsResult, CallContext, CallOptions, Outcome } from "@open-marketing/contracts";
import type { BrowserAuditPort, BrowserBackendsPort, BrowserDigest, BrowserFilesPort, BrowserSettingsPort } from "./ports.js";
import { isSecretField, maskOutline, originOf, pageLabel, sensitiveRefs, siteAccess, siteAllows, supports, unattendedAllows, untrusted } from "./rules.js";
import type { UntrustedText } from "./rules.js";
import type { BrowserSettings, BrowserSiteMode } from "./schemas.js";
import { createBrowserActions, type TabState, type Target } from "./actions.js";
import { createPostingAccounts, type PostingAccountsPort } from "./posting-account.js";
import { createTabRegistry, visibleTab, syncTabs } from "./tab-registry.js";

export type BrowserServiceDeps = { postingAccounts: PostingAccountsPort; backends: BrowserBackendsPort; settings: BrowserSettingsPort; audit: BrowserAuditPort; files: BrowserFilesPort; digest: BrowserDigest;
  effectiveBackend?(input: { context: CallContext; settings: BrowserSettings }): Promise<string | null>;
  agentTask(input: { context: CallContext }): Outcome<string>; allowSharedTabs(input: { backendId: string }): boolean };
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
type Session = { settings: BrowserSettings; driver: BrowserDriver; task?: string; tabs: Map<string, TabState>; allowSharedTabs: boolean };
type CaptureInput = Parameters<NonNullable<BrowserDriver["captureCredential"]>>[0] & { context: CallContext };

function ok<T>(required: { value: T }): Outcome<T> { return { ok: true, value: required.value }; }
const noBackend: Outcome<never> = { ok: false, error: { code: "unavailable", message: "browser.no_backend: pick a browser in Settings → Browser", retryable: false } };
const ownerOnly: Outcome<never> = { ok: false, error: { code: "forbidden", message: "browser.owner_only", retryable: false } };
const lookDeadlineMs = 20_000;

/** Include backend resolution and media saving in the deadline. An explicit wait keeps its own budget. */
async function boundedLook<T>(input: { request: BrowserLookRequest; work(options: CallOptions): Promise<Outcome<T>> }, options?: CallOptions): Promise<Outcome<T>> {
  if (options?.signal?.aborted) return browserRefusal({ reason: "stopped" });
  const extra = input.request.op === "wait" ? input.request.timeoutMs : 0;
  const deadline = new AbortController();
  const signal = options?.signal ? AbortSignal.any([options.signal, deadline.signal]) : deadline.signal;
  const expired = Promise.withResolvers<Outcome<T>>();
  const stopped = () => expired.resolve(browserRefusal({ reason: "stopped" }));
  options?.signal?.addEventListener("abort", stopped, { once: true });
  const timer = setTimeout(() => {
    expired.resolve({ ok: false, error: { code: "unavailable", message: "browser.look_timeout: The browser took too long. Try a fresh snapshot or list tabs.", retryable: true } });
    deadline.abort();
  }, lookDeadlineMs + extra);
  try { return await Promise.race([expired.promise, input.work({ signal })]); }
  finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener("abort", stopped);
  }
}

function explainLookConflict({ result }: { result: Extract<Outcome<never>, { ok: false }> }): Outcome<never> {
  switch (result.error.message) {
    case "browser.stale_ref": return browserRefusal({ reason: "stale_ref", detail: "This reference is out of date. Take a fresh snapshot." });
    case "browser.tab_gone": return browserRefusal({ reason: "tab_gone", detail: "This tab is gone. List tabs to choose an open one." });
    case "browser.dialog_open": return browserRefusal({ reason: "dialog_open", detail: "A dialog is holding this tab. Handle the dialog before looking again." });
    default: return result;
  }
}

function readableSites({ sites, settings }: { sites: BrowserTabsResult["recentSites"]; settings: BrowserSettings }) {
  const checked = browserRecentSitesSchema.safeParse(sites);
  if (!checked.success) return [];
  return checked.data.filter(({ origin }) => siteAllows({ access: siteAccess({ settings, origin }), write: false }))
    .map(site => ({ ...site, title: pageLabel({ raw: site.title }) }));
}

const waitingForOwner = (): Outcome<never> => browserRefusal({ reason: "needs_user", detail: "the owner has this tab. Wait for Hand back in Browser" });
const heldByOwner = ({ tab }: { tab: TabState }): boolean => tab.controller === "user";

/** The one safety wrapper around every backend: Stop-all latch, cron read-only, site rules, secret masking,
 * untrusted-text envelopes, commit classification and audit before/after. All state lives in this closure. */
export function createBrowserService(required: BrowserServiceDeps) {
  const registry = createTabRegistry({});
  const inFlight = new Set<AbortController>();
  const postingAccounts = createPostingAccounts({ store: required.postingAccounts });
  const { act, checkCommit, commit, refuseSecretProbe } = createBrowserActions({ ...required, postingAccounts, guarded, openTarget });

  function taskFor(input: { context: CallContext }): Outcome<string | undefined> {
    return input.context.principal.kind === "agent" ? required.agentTask(input) : ok({ value: undefined });
  }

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
    const backendId = required.effectiveBackend ? await required.effectiveBackend({ context: input.context, settings: settings.value }) : settings.value.backendPluginId;
    if (!backendId) return noBackend;
    const task = taskFor(input);
    if (!task.ok) return task;
    const driver = await required.backends.resolve({ context: input.context, backendId }, options);
    return driver.ok ? ok({ value: { settings: settings.value, driver: driver.value, task: task.value,
      tabs: registry.forBackend({ ...input, backendId }), allowSharedTabs: required.allowSharedTabs({ backendId }) } }) : driver;
  }

  function target(input: { session: Session; tabId: string; write: boolean }): Outcome<Target> {
    const tab = input.session.tabs.get(input.tabId);
    if (!tab || !visibleTab({ tab, ...input.session })) return browserRefusal({ reason: "tab_gone", detail: "list tabs again" });
    if (input.write && tab.controller === "user") return browserRefusal({ reason: "needs_user", detail: "the user has control of this tab" });
    if (!siteAllows({ access: siteAccess({ settings: input.session.settings, origin: tab.origin }), write: input.write })) return browserRefusal({ reason: "site_blocked" });
    return ok({ value: { ...input.session, tabId: input.tabId, tab } });
  }

  async function openTarget(input: { context: CallContext; tabId: string; write: boolean }, options: CallOptions): Promise<Outcome<Target>> {
    const session = await open(input, options);
    return session.ok ? target({ session: session.value, tabId: input.tabId, write: input.write }) : session;
  }

  function tabsGate(input: { session: Session; request: BrowserTabsRequest }): Outcome<void> {
    const { request } = input;
    const url = "url" in request ? request.url : undefined;
    if (url && !siteAllows({ access: siteAccess({ settings: input.session.settings, origin: originOf({ url }) }), write: false })) return browserRefusal({ reason: "site_blocked" });
    if (!("tabId" in request)) return ok({ value: undefined });
    const known = target({ session: input.session, tabId: request.tabId, write: false });
    if (!known.ok) return known;
    return heldByOwner(known.value) ? waitingForOwner() : ok({ value: undefined });
  }

  /** Tabs and navigation (read policy; crons may list/open/navigate/history). */
  function tabsOp(input: { context: CallContext; request: BrowserTabsRequest }, options?: CallOptions): Promise<Outcome<BrowserTabsResult>> {
    if (!unattendedAllows({ context: input.context, tool: "tabs", op: input.request.op })) return Promise.resolve(browserRefusal({ reason: "attended_only" }));
    return guarded({ work: async call => {
      const session = await open(input, call);
      if (!session.ok) return session;
      const work = () => performTabs({ session: session.value, request: input.request }, call);
      return input.request.op === "open" ? registry.trackOpen({ tabs: session.value.tabs, work }) : work();
    } }, options);
  }

  async function performTabs({ session, request }: { session: Session; request: BrowserTabsRequest }, call: CallOptions): Promise<Outcome<BrowserTabsResult>> {
    if (call.signal?.aborted) return browserRefusal({ reason: "stopped" });
    const gate = tabsGate({ session, request });
    if (!gate.ok) return gate;
    const { pending, revision } = registry.openStatus(session);
    const result = await session.driver.tabs(request, call);
    if (!result.ok) return result;
    const current = registry.openStatus(session);
    const unstable = pending > 0 || current.revision !== revision;
    const tabs = syncTabs({ ...session, list: result.value.tabs, opened: request.op === "open", unstable });
    const recentSites = request.op === "list" ? readableSites({ sites: result.value.recentSites, settings: session.settings }) : [];
    return ok({ value: recentSites.length ? { tabs, recentSites } : { tabs } });
  }

  function elementView(input: { element: BrowserElement }): BrowserElementView {
    const { fieldId, fieldName, name, formContext: _formContext, dialogContext: _dialogContext, ...element } = input.element;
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
    input.target.tab.title = pageLabel({ raw: snapshot.title }) || undefined;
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
    return guarded({ work: call => boundedLook({ request: input.request, work: bounded => readLook(input, bounded) }, call) }, options);
  }

  async function readLook(input: { context: CallContext; request: BrowserLookRequest }, call: CallOptions): Promise<Outcome<BrowserLookView>> {
    const opened = await openTarget({ context: input.context, tabId: input.request.tabId, write: false }, call);
    if (!opened.ok) return opened;
    if (heldByOwner(opened.value)) return waitingForOwner();
    if (!supports({ capabilities: opened.value.driver.capabilities({}), kind: input.request.op })) return browserRefusal({ reason: "unsupported" });
    const probe = await refuseSecretProbe({ target: opened.value, request: input.request }, call);
    if (!probe.ok) return probe;
    if (call.signal?.aborted) return browserRefusal({ reason: "stopped" });
    const request = input.request.op === "screenshot" ? { ...input.request, mask: [...new Set([...input.request.mask, ...opened.value.tab.sensitive])].slice(0, 64) } : input.request;
    const result = await opened.value.driver.look(request, call);
    if (call.signal?.aborted) return browserRefusal({ reason: "stopped" });
    if (heldByOwner(opened.value)) return waitingForOwner();
    if (result.ok) return lookView({ context: input.context, target: opened.value, result: result.value }, call);
    return explainLookConflict({ result });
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
      if (!result.ok) return result;
      const tab = opened.value.tab;
      tab.controller = result.value.state === "waiting_for_user" ? "user" : "agent";
      return ok({ value: { tabId: result.value.tabId, state: result.value.state,
        ...(tab.controller === "user" ? { title: tab.title ?? tab.origin ?? undefined } : {}) } });
    } }, options);
  }

  /** Stop-all: persist the latch, abort in-flight calls, stop every backend that owns a tab. No card; idempotent. */
  async function stopAll(input: { context: CallContext }, options?: CallOptions): Promise<Outcome<void>> {
    const current = await required.settings.get({ context: input.context }, options);
    if (!current.ok) return current;
    const saved = await required.settings.set({ context: input.context, value: { ...current.value, stopped: true } }, options);
    for (const controller of inFlight) controller.abort();
    for (const [backendId, tabs] of registry.backends(input)) {
      if (!tabs.size && !registry.openStatus({ tabs }).pending) continue;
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
    const task = taskFor(input);
    if (!task.ok) return task;
    return ok({ value: { settings: settings.value, tabs: registry.state({ ...input, task: task.value, allowSharedTabs: required.allowSharedTabs }) } });
  }

  /** Aborts in-flight calls and forgets tabs; drivers belong to the backends port. */
  function dispose(_required: Record<string, never>): void {
    for (const controller of inFlight) controller.abort();
    registry.clear({});
  }

  return { tabs: tabsOp, look, act, checkCommit, commit, checkCredentialCapture, captureCredential, handoff, stopAll, resume, setSite, state, dispose, postingAccounts };
}

export type BrowserService = ReturnType<typeof createBrowserService>;
