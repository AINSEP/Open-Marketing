import type { Locator, Page } from "playwright-core";
import { browserRefusal } from "@open-marketing/contracts";
import type { BrowserCondition, BrowserElement, BrowserSnapshot, Outcome } from "@open-marketing/contracts";
import type { TabState } from "./connection.js";

const lookTimeoutMs = 2000;
const outlineTimeoutMs = 8000;
const pageChanged = "The page changed while it was being read. Take a fresh snapshot.";
const outlineLimit = 40_960;
/** Roles whose snapshot line can carry a value; each one is reported in `fields` with its DOM attributes. */
const fieldRoles = new Set(["textbox", "searchbox", "combobox", "listbox", "spinbutton", "slider", "checkbox", "radio", "switch", "option"]);
const lineShape = /^\s*- ([a-z]+)(?: "((?:[^"\\]|\\.)*)")?(?:\s+\[[^\]]+\])*?\s+\[ref=([A-Za-z0-9]+)\]/;

function ok<T>(required: { value: T }): Outcome<T> { return { ok: true, value: required.value }; }

/** Runs inside the element's own frame (cross-site iframes included), so frameOrigin is that frame's origin. */
function describeElement(element: Element) {
  const el = element as HTMLInputElement;
  const tag = el.tagName.toLowerCase();
  const attribute = (input: { name: string }) => el.getAttribute(input.name) ?? undefined;
  const type = typeOf({ element: el, tag });
  const form = formFacts({ element: el, tag, type });
  const dialog = el.closest("dialog,[role=dialog],[role=alertdialog]");
  const dialogContext = dialog ? (labelOf({ element: dialog }) ?? dialog.textContent)?.trim().slice(0, 512) : undefined;

  function typeOf({ element, tag }: { element: HTMLInputElement; tag: string }) {
    if (tag === "input") return element.type || "text";
    if (tag === "button") return element.type;
  }

  function formFacts({ element, tag, type }: { element: HTMLInputElement; tag: string; type?: string }) {
    const form = element.form;
    if (!form) return { submitsForm: false };
    const submitsForm = type === "submit" || (tag === "input" && type === "image");
    const enterSubmitsForm = tag === "input" && /^(text|search|url|tel|email|password|number)$/.test(type ?? "");
    return { submitsForm, enterSubmitsForm, formContext: describeForm({ form, enterSubmitsForm }) };
  }

  function labelOf({ element }: { element: Element }): string | null | undefined {
    const labelledBy = element.getAttribute("aria-labelledby")?.split(/\s+/).slice(0, 8);
    const label = labelledBy?.map(id => element.ownerDocument.getElementById(id)?.textContent).filter(Boolean).join(" ");
    return element.getAttribute("aria-label") ?? (label || element.querySelector("legend,h1,h2,h3")?.textContent);
  }

  function describeForm({ form, enterSubmitsForm }: { form: HTMLFormElement; enterSubmitsForm: boolean }): string {
    const submit = enterSubmitsForm ? form.querySelector("button:not([type]),button[type=submit],input[type=submit]") : null;
    const submitLabel = submit && (submit.getAttribute("aria-label") ?? submit.getAttribute("value") ?? submit.textContent);
    const fields = Array.from(form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("textarea, [contenteditable], input[name]")).slice(0, 12)
      .map(field => field.getAttribute("aria-label") ?? field.labels?.[0]?.textContent ?? field.getAttribute("name") ?? field.getAttribute("placeholder"));
    const facts = [labelOf({ element: form }), form.name, form.id, form.getAttribute("action")?.split(/[?#]/)[0], submitLabel, ...fields];
    return facts.filter(Boolean).join(" ").replace(/[_/-]/g, " ").slice(0, 512);
  }

  return { tag: tag.slice(0, 32), inputType: tag === "input" ? type : undefined, autocomplete: attribute({ name: "autocomplete" })?.slice(0, 64),
    fieldName: attribute({ name: "name" })?.slice(0, 128), fieldId: el.id ? el.id.slice(0, 128) : undefined, ...form,
    ...(dialogContext && { dialogContext }),
    disabled: el.matches(":disabled") || attribute({ name: "aria-disabled" }) === "true", frameOrigin: (el.ownerDocument.location?.origin ?? "").slice(0, 512) };
}

/** Our ref `<generation>.<playwright ref>` → a locator, or stale_ref when the generation moved on or the element left the page. */
export async function locate(required: { tab: TabState; ref: string }): Promise<Outcome<{ locator: Locator; role: string; name: string }>> {
  const [generation, native] = required.ref.split(".");
  const known = native === undefined ? undefined : required.tab.refs.get(native);
  if (Number(generation) !== required.tab.generation || !known) return browserRefusal({ reason: "stale_ref" });
  const locator = required.tab.page.locator("aria-ref=" + native);
  if (await locator.count().catch(() => { /* A detached target is unusable and already returns a typed stale-reference refusal. */ return 0; }) === 0) return browserRefusal({ reason: "stale_ref" });
  return ok({ value: { locator, ...known } });
}

export async function describe(required: { tab: TabState; ref: string }): Promise<Outcome<BrowserElement>> {
  const found = await locate(required);
  if (!found.ok) return found;
  try {
    const facts = await found.value.locator.evaluate(describeElement, undefined, { timeout: lookTimeoutMs });
    const element: BrowserElement = { ref: required.ref, role: found.value.role.slice(0, 40), name: found.value.name.slice(0, 512), ...facts };
    for (const key of ["inputType", "autocomplete", "fieldName", "fieldId"] as const) if (element[key] === undefined) delete element[key];
    return ok({ value: element });
  } catch { return browserRefusal({ reason: "stale_ref" }); }
}

/** Reads names again first: `describe` alone repeats the name from the last snapshot.
 * Playwright keeps the ref of an unchanged element; a renamed or replaced one becomes stale_ref. */
async function describeLive(required: { tab: TabState; ref: string }): Promise<Outcome<BrowserElement>> {
  const { tab } = required;
  const generation = tab.generation;
  const raw = await tab.page.ariaSnapshot({ mode: "ai", timeout: outlineTimeoutMs });
  if (tab.generation !== generation) return browserRefusal({ reason: "stale_ref" });
  readOutline({ tab, raw });
  return describe(required);
}

/** `live` reads the name from the page now instead of repeating the one from the last snapshot. */
export async function readElement(required: { tab: TabState; ref: string; live?: true }): Promise<Outcome<BrowserElement>> {
  return required.live ? describeLive(required) : describe(required);
}

function unescape(required: { name: string }): string { return required.name.replace(/\\(.)/g, "$1"); }

/** Rewrites Playwright refs to generation refs and records role/name per ref. */
function readOutline(required: { tab: TabState; raw: string }): { outline: string; truncated: boolean; fieldRefs: string[] } {
  const { tab } = required;
  tab.refs.clear();
  const fieldRefs: string[] = [];
  const lines = required.raw.split("\n").map(line => {
    const match = lineShape.exec(line);
    if (!match) return line;
    const [, role = "", name = "", native = ""] = match;
    tab.refs.set(native, { role, name: unescape({ name }) });
    if (fieldRoles.has(role)) fieldRefs.push(tab.generation + "." + native);
    const refStart = match[0].lastIndexOf("[ref=");
    return line.slice(0, refStart) + "[ref=" + tab.generation + "." + native + "]" + line.slice(match[0].length);
  });
  let outline = lines.join("\n");
  const truncated = outline.length > outlineLimit;
  if (truncated) outline = outline.slice(0, outline.lastIndexOf("\n", outlineLimit));
  return { outline, truncated, fieldRefs };
}

/** Password-looking fields first, so the 200-field cap never drops a secret field the outline still shows. */
function capFields(required: { fields: BrowserElement[] }): BrowserElement[] {
  const secret = (element: BrowserElement) => element.inputType === "password" || /cc-|one-time|password/.test(element.autocomplete ?? "") ? 0 : 1;
  return required.fields.length <= 200 ? required.fields : [...required.fields].sort((a, b) => secret(a) - secret(b)).slice(0, 200);
}

/** aria snapshot (pierces open shadow roots and out-of-process iframes) plus DOM attributes for every field line. */
export async function snapshot(required: { tab: TabState; includeText: boolean; snapshotId: string }): Promise<Outcome<BrowserSnapshot>> {
  const { tab } = required;
  const generation = tab.generation;
  const raw = await tab.page.ariaSnapshot({ mode: "ai", timeout: outlineTimeoutMs });
  if (tab.generation !== generation) return browserRefusal({ reason: "stale_ref", detail: pageChanged });
  const read = readOutline({ tab, raw });
  const [described, heading] = await Promise.all([
    Promise.all(read.fieldRefs.map(ref => describe({ tab, ref }))),
    snapshotHeading({ page: tab.page, includeText: required.includeText }),
  ]);
  if (tab.generation !== generation) return browserRefusal({ reason: "stale_ref", detail: pageChanged });
  const fields = capFields({ fields: described.flatMap(item => item.ok ? [item.value] : []) });
  const top = originOf({ url: tab.page.url() });
  const frames = tab.page.frames().slice(1).map(frame => originOf({ url: frame.url() })).filter((origin): origin is string => !!origin && origin !== top)
    .slice(0, 32).map(origin => ({ origin, shared: true }));
  return ok({ value: { snapshotId: required.snapshotId, url: tab.page.url().slice(0, 2048), ...heading,
    outline: read.outline, fields, frames, truncated: read.truncated } });
}

async function snapshotHeading({ page, includeText }: { page: Page; includeText: boolean }): Promise<{ title: string; text?: string }> {
  // Read the current document without waiting for load or for a separate body query. A page that is too busy to
  // answer still gets its outline, with an empty title. Omit unavailable text so only a successful read can report empty text.
  return page.locator(":root").evaluate((root, withText) => ({
    title: root.ownerDocument.title.slice(0, 512),
    ...(withText && root.ownerDocument.body ? { text: root.ownerDocument.body.innerText.slice(0, 16_384) } : {}),
  }), includeText, { timeout: lookTimeoutMs }).catch(() => /* A page can navigate while its optional title is being read. */ ({ title: "" }));
}

export function originOf(required: { url: string }): string | undefined {
  return URL.canParse(required.url) && /^https?:$/.test(new URL(required.url).protocol) ? new URL(required.url).origin : undefined;
}

/** Element matches by accessible name (case-insensitive), from a fresh snapshot. */
export async function find(required: { tab: TabState; query: string; role?: string }): Promise<Outcome<BrowserElement[]>> {
  const { tab } = required;
  const generation = tab.generation;
  const raw = await tab.page.ariaSnapshot({ mode: "ai", timeout: outlineTimeoutMs });
  if (tab.generation !== generation) return browserRefusal({ reason: "stale_ref", detail: pageChanged });
  readOutline({ tab, raw });
  const query = required.query.toLowerCase();
  const refs = [...required.tab.refs.entries()].filter(([, entry]) => entry.name.toLowerCase().includes(query) && (!required.role || entry.role === required.role)).slice(0, 25);
  const matches = await Promise.all(refs.map(([native]) => describe({ tab: required.tab, ref: required.tab.generation + "." + native })));
  return ok({ value: matches.flatMap(item => item.ok ? [item.value] : []) });
}

async function elementState(required: { locator: Locator; state: Extract<BrowserCondition, { kind: "element" }>["state"] }): Promise<boolean> {
  const { locator } = required;
  switch (required.state) {
    case "visible": return locator.isVisible();
    case "hidden": return locator.isHidden();
    case "enabled": return locator.isEnabled({ timeout: lookTimeoutMs });
    case "disabled": return locator.isDisabled({ timeout: lookTimeoutMs });
    case "checked": return locator.isChecked({ timeout: lookTimeoutMs });
    case "unchecked": return !(await locator.isChecked({ timeout: lookTimeoutMs }));
  }
}

async function pageText(required: { page: Page }): Promise<Outcome<string>> {
  try {
    return ok({ value: await required.page.locator("body").innerText({ timeout: lookTimeoutMs }) });
  } catch {
    // An unreadable document cannot establish that text is absent.
    return browserRefusal({ reason: "stale_ref", detail: pageChanged });
  }
}

/** One evaluation of a condition. A stale ref is a refusal, not a false. */
export async function holds(required: { tab: TabState; condition: BrowserCondition }): Promise<Outcome<boolean>> {
  const { condition, tab } = required;
  if (condition.kind === "url_contains") return ok({ value: tab.page.url().includes(condition.text) });
  if (condition.kind !== "element" && condition.kind !== "value") {
    const text = await pageText({ page: tab.page });
    if (!text.ok) return text;
    const present = text.value.includes(condition.text);
    return ok({ value: condition.kind === "text_present" ? present : !present });
  }
  const found = await locate({ tab, ref: condition.ref });
  if (!found.ok) return found;
  const { locator } = found.value;
  try {
    if (condition.kind === "value") return ok({ value: await locator.inputValue({ timeout: lookTimeoutMs }) === condition.value });
    return ok({ value: await elementState({ locator, state: condition.state }) });
  } catch { /* An unavailable element cannot satisfy the requested condition. */ return ok({ value: false }); }
}
