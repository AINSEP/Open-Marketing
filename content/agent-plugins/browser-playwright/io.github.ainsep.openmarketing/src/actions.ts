import type { Dialog, Locator, Page } from "playwright-core";
import { browserRefusal } from "@open-marketing/contracts";
import type { BrowserActReceipt, BrowserAction, Outcome } from "@open-marketing/contracts";
import type { Live, TabState } from "./connection.js";
import { locate } from "./snapshot.js";

const actionTimeoutMs = 10_000;
const settleMs = 400;
const downloadWaitMs = 30_000;
const popupWaitMs = 5000;
type Dispatch = { run: () => Promise<unknown>; download?: boolean; downloadUrl?: string; priorDialog?: Dialog };

const ok = <T>(input: { value: T }): Outcome<T> => ({ ok: true, value: input.value });
const delay = (input: { ms: number }) => new Promise<void>(resolve => { setTimeout(resolve, input.ms); });

async function target(required: { tab: TabState; ref: string }) {
  const found = await locate(required);
  return found.ok ? ok({ value: found.value.locator }) : found;
}

const activationKeys = new Set(["Enter", "NumpadEnter", "Space"]);

/** An activation key is sent only while the referenced control holds focus. */
async function pressAction({ locator, key }: { locator: Locator; key: string }): Promise<Outcome<Dispatch>> {
  const options = { timeout: actionTimeoutMs };
  if (key.split("+").some(part => activationKeys.has(part))) {
    await locator.focus(options);
    const held = await locator.evaluate(element => (element.getRootNode() as Document | ShadowRoot).activeElement === element, undefined, options);
    if (!held) return browserRefusal({ reason: "unsupported", detail: "that element cannot take keyboard focus; click it or name a focusable control" });
  }
  return ok({ value: { run: () => locator.press(key, options) } });
}

/** A dispatch for actions on one element. */
async function elementAction(required: { tab: TabState; action: BrowserAction }): Promise<Outcome<Dispatch> | undefined> {
  const { action, tab } = required;
  if (!("ref" in action) || action.ref === undefined || action.kind === "drag") return undefined;
  const element = await target({ tab, ref: action.ref });
  if (!element.ok) return element;
  const locator = element.value;
  const options = { timeout: actionTimeoutMs };
  switch (action.kind) {
    case "click": return ok({ value: { run: () => locator.click({ ...options, button: action.button === "right" ? "right" : "left", clickCount: action.button === "double" ? 2 : 1 }) } });
    case "type": return ok({ value: { run: () => locator.fill(action.text, options) } });
    case "select": return ok({ value: { run: () => locator.selectOption({ label: action.label }, options) } });
    case "check": return ok({ value: { run: () => locator.setChecked(action.checked, options) } });
    case "press": return pressAction({ locator, key: action.key });
    case "hover": return ok({ value: { run: () => locator.hover(options) } });
    case "download": return ok({ value: { run: () => locator.click(options), download: true,
      downloadUrl: await locator.evaluate(element => element instanceof HTMLAnchorElement ? element.href : undefined, undefined, options).catch(() => { /* Only anchors expose a source URL. The download intent can continue without this hint. */ return undefined; }) } });
    default: return undefined;
  }
}

/** fill_form: resolve every ref first, so a stale ref changes nothing. */
async function fillForm(required: { tab: TabState; fields: Extract<BrowserAction, { kind: "fill_form" }>["fields"] }): Promise<Outcome<Dispatch>> {
  const steps: (() => Promise<unknown>)[] = [];
  for (const field of required.fields) {
    const element = await target({ tab: required.tab, ref: field.ref });
    if (!element.ok) return element;
    const locator = element.value;
    if (field.text !== undefined) steps.push(() => locator.fill(field.text!, { timeout: actionTimeoutMs }));
    if (field.label !== undefined) steps.push(() => locator.selectOption({ label: field.label! }, { timeout: actionTimeoutMs }));
    if (field.checked !== undefined) steps.push(() => locator.setChecked(field.checked!, { timeout: actionTimeoutMs }));
  }
  return ok({ value: { run: async () => { for (const step of steps) await step(); } } });
}

async function upload(required: { tab: TabState; action: Extract<BrowserAction, { kind: "upload" }>; localFiles?: readonly string[] }): Promise<Outcome<Dispatch>> {
  if (required.localFiles?.length !== required.action.files.length) return browserRefusal({ reason: "unsupported", detail: "the in-app browser uploads media library files" });
  const element = await target({ tab: required.tab, ref: required.action.ref });
  return element.ok ? ok({ value: { run: () => element.value.setInputFiles([...required.localFiles!], { timeout: actionTimeoutMs }) } }) : element;
}

/** Downloads by URL go through a temporary download link, so the desktop's will-download saves them. */
function downloadUrl(required: { page: Page; url: string }): Dispatch {
  return { download: true, downloadUrl: required.url, run: () => required.page.evaluate(url => {
    const link = document.createElement("a");
    link.href = url;
    link.download = "";
    document.body.append(link);
    link.click();
    link.remove();
  }, required.url) };
}

type Planned = Promise<Outcome<Dispatch>> | Outcome<Dispatch> | undefined;

function dialogAction(required: { tab: TabState; action: Extract<BrowserAction, { kind: "dialog" }> }): Outcome<Dispatch> {
  const { action, tab } = required;
  const dialog = tab.dialog;
  if (!dialog) return browserRefusal({ reason: "stale_ref", detail: "no dialog is open" });
  return ok({ value: { priorDialog: dialog, run: async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("dialog handling timed out")), actionTimeoutMs);
    });
    try { await Promise.race([action.action === "accept" ? dialog.accept(action.text) : dialog.dismiss(), timeout]); }
    // Playwright marks a dialog handled before the CDP call, so a rejected accept/dismiss can never be retried: clear it once the call settles.
    finally { clearTimeout(timer); if (tab.dialog === dialog) tab.dialog = undefined; }
  } } });
}

function downloadAction(required: { page: Page; action: Extract<BrowserAction, { kind: "download" }> }): Outcome<Dispatch> | undefined {
  const { action } = required;
  if (action.pdf) return browserRefusal({ reason: "unsupported", detail: "PDF capture is not available in the in-app browser" });
  if (action.ref !== undefined) return undefined;
  return action.url ? ok({ value: downloadUrl({ page: required.page, url: action.url }) }) : browserRefusal({ reason: "unsupported", detail: "give a link or a URL to download" });
}

/** Actions that do not go through one element ref; undefined hands over to elementAction. */
function pageAction(required: { tab: TabState; action: BrowserAction; localFiles?: readonly string[] }): Planned {
  const { action, tab } = required;
  switch (action.kind) {
    case "fill_form": return fillForm({ tab, fields: action.fields });
    case "upload": return upload({ tab, action, localFiles: required.localFiles });
    case "download": return downloadAction({ page: tab.page, action });
    case "press": return action.ref === undefined ? ok({ value: { run: () => tab.page.keyboard.press(action.key) } }) : undefined;
    default: return undefined;
  }
}

/** Everything the in-app browser can do, as one dispatch; undeclared optional kinds are unsupported. */
export async function plan(required: { tab: TabState; action: BrowserAction; localFiles?: readonly string[] }): Promise<Outcome<Dispatch>> {
  const { action, tab } = required;
  if (action.kind === "dialog") return dialogAction({ tab, action });
  if (tab.dialog) return browserRefusal({ reason: "dialog_open" });
  const direct = await pageAction(required);
  if (direct) return direct;
  const element = await elementAction({ tab, action });
  return element ?? browserRefusal({ reason: "unsupported", detail: action.kind + " is not available in the in-app browser" });
}

/** Waits for the click to finish, a new dialog to open (a pending dialog blocks the click), or the timeout. A dialog
 * that was already open before the action does not count: it is the one the action is dismissing. */
async function settle(required: { tab: TabState; running: Promise<unknown> }, optional: { prior?: TabState["dialog"] } = {}): Promise<"done" | "dialog"> {
  let polling = true;
  const opened = () => required.tab.dialog !== undefined && required.tab.dialog !== optional.prior;
  const dialog = (async () => { while (polling && !opened()) await delay({ ms: 50 }); return "dialog" as const; })();
  try { return await Promise.race([required.running.then(() => "done" as const), dialog]); }
  finally { polling = false; }
}

/** The desktop announced a new window during the action: wait until Playwright has it as a page. */
async function awaitPopup(required: { live: Live; before: { pages: Set<string>; windows: number } }): Promise<string | undefined> {
  const fresh = () => [...required.live.tabs.keys()].find(tabId => !required.before.pages.has(tabId));
  const deadline = Date.now() + popupWaitMs;
  while (required.live.windowsOpened.count > required.before.windows && !fresh() && Date.now() < deadline) await delay({ ms: 50 });
  return fresh();
}

async function awaitDownload(required: { live: Live; before: number; waitMs: number }): Promise<Live["downloads"]["last"]> {
  const deadline = Date.now() + required.waitMs;
  while (required.live.downloads.count === required.before && Date.now() < deadline) await delay({ ms: 100 });
  return required.live.downloads.count === required.before ? undefined : required.live.downloads.last;
}

/** What the page shows after an action: where it is, a new tab, an open dialog, a finished download. */
function observe(required: { tab: TabState; beforeUrl: string; newTabId?: string; download?: Live["downloads"]["last"] }): BrowserActReceipt["observed"] {
  const { tab, newTabId, download } = required;
  const url = tab.page.isClosed() ? undefined : tab.page.url().slice(0, 2048);
  const dialog = tab.dialog ? { type: tab.dialog.type() as "alert" | "confirm" | "prompt" | "beforeunload", message: tab.dialog.message().slice(0, 1024) } : undefined;
  return { ...(url === undefined ? {} : { url }), navigated: url !== undefined && url !== required.beforeUrl, ...(newTabId ? { newTabId } : {}),
    ...(dialog ? { dialog } : {}), ...(download && download.state === "completed" ? { download: { name: download.name.slice(0, 255), bytes: download.bytes } } : {}) };
}

function sameOrigin({ url, pageUrl }: { url: string; pageUrl: string }): boolean {
  return /^https?:\/\//.test(url) && URL.canParse(url) && URL.canParse(pageUrl) && new URL(url).origin === new URL(pageUrl).origin;
}

function watchDownload({ dispatch, live, tab }: { dispatch: Dispatch; live: Live; tab: TabState }) {
  const url = dispatch.downloadUrl;
  const save = live.savedDownload;
  if (!url || !save || !sameOrigin({ url, pageUrl: tab.page.url() })) return undefined;
  return tab.page.waitForEvent('download', { timeout: downloadWaitMs, predicate: event => event.url() === url })
    .then(download => save({ download })).catch(() => { /* Only a saved file is evidence of a download. Leave the observation absent otherwise. */ return undefined; });
}

/** Runs one dispatch and reports what was observed. `sent` only: a backend never confirms by itself. Errors mid-action are `unknown`. */
export async function perform(required: { live: Live; tab: TabState; dispatch: Dispatch }): Promise<Outcome<BrowserActReceipt>> {
  const { live, tab } = required;
  const before = { url: tab.page.url(), pages: new Set(live.tabs.keys()), downloads: live.downloads.count, windows: live.windowsOpened.count };
  const exactDownload = watchDownload(required);
  const running = required.dispatch.run();
  running.catch(() => undefined); // a click held by a dialog settles later
  let status: BrowserActReceipt["status"] = "sent";
  try { if (await settle({ tab, running }, { prior: required.dispatch.priorDialog }) === "done") await delay({ ms: settleMs }); }
  catch { /* An action may have taken effect before its reply was lost. */ status = "unknown"; }
  // A failed action gets one short look for a download it may have started, not the full download timeout.
  const waitMs = status === "unknown" ? settleMs : downloadWaitMs;
  const staged = exactDownload ? await Promise.race([exactDownload, delay({ ms: waitMs }).then(() => undefined)]) : undefined;
  const download = exactDownload ? staged : required.dispatch.download ? await awaitDownload({ live, before: before.downloads, waitMs }) : undefined;
  const newTabId = await awaitPopup({ live, before });
  const observed = observe({ tab, beforeUrl: before.url, newTabId, download });
  if (staged && observed.download) Object.defineProperty(observed.download, 'openBytes', { value: staged.openBytes });
  return ok({ value: { status, observed } });
}
