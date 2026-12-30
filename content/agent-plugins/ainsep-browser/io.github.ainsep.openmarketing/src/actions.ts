import { isAbsolute } from "node:path";
import { browserRefusal } from "@open-marketing/contracts";
import type { BrowserAction, Outcome } from "@open-marketing/contracts";

/** One AINSEP tool call for one port action. `armDialog`: watch for JavaScript dialogs first (AINSEP only sees dialogs it watches). */
export type ToolCall = { readonly name: string; readonly args: Record<string, unknown>; readonly armDialog?: boolean };
type Context = { readonly tabId: number; readonly firefox: boolean };
type Of<K extends BrowserAction["kind"]> = Extract<BrowserAction, { kind: K }>;

const plainKeys = new Set(["Enter", "Space", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);
const nativeKeys = new Set(["Tab", "Backspace", "Delete"]);
const shiftKeys = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]);
const maxText = 2048;

function ok(required: ToolCall): Outcome<ToolCall> { return { ok: true, value: required }; }
function unsupported(required: { detail: string }): Outcome<ToolCall> { return browserRefusal({ reason: "unsupported", detail: required.detail }); }
function chromeOnly(required: { context: Context; call: ToolCall }): Outcome<ToolCall> {
  return required.context.firefox ? unsupported({ detail: "not available in AINSEP for Firefox" }) : ok(required.call);
}

/** AINSEP keys: a plain set everywhere; Tab, Backspace, Delete and Shift+ need Chrome's native input. */
export function keyArgs(required: { key: string; firefox: boolean }): Record<string, unknown> | undefined {
  if (plainKeys.has(required.key)) return { key: required.key };
  if (required.firefox) return undefined;
  if (nativeKeys.has(required.key)) return { key: required.key, native: true };
  const [modifier, key] = required.key.split("+");
  return modifier === "Shift" && key !== undefined && shiftKeys.has(key) ? { key, native: true, shift: true } : undefined;
}

function press(required: { action: Of<"press">; context: Context }): Outcome<ToolCall> {
  const { action, context } = required;
  if (action.ref === undefined) return unsupported({ detail: "AINSEP presses keys on a ref; pass the focused control's ref" });
  const keys = keyArgs({ key: action.key, firefox: context.firefox });
  return keys ? ok({ name: "browser_press", args: { tabId: context.tabId, ref: action.ref, ...keys }, armDialog: !context.firefox }) : unsupported({ detail: "AINSEP cannot press " + action.key });
}

type FormField = Of<"fill_form">["fields"][number];
function formField(required: { field: FormField }): Record<string, unknown> | undefined {
  const { ref, text, label, checked } = required.field;
  const values = [text, label, checked].filter(value => value !== undefined);
  if (values.length !== 1 || (text?.length ?? 0) > maxText) return undefined;
  if (text !== undefined) return { ref, kind: "text", text };
  return label === undefined ? { ref, kind: "check", checked } : { ref, kind: "select", label };
}

function fillForm(required: { action: Of<"fill_form">; context: Context }): Outcome<ToolCall> {
  const fields = required.action.fields.map(field => formField({ field }));
  if (fields.some(field => field === undefined)) return unsupported({ detail: "AINSEP fills one value (≤2048 chars) per field" });
  return ok({ name: "browser_fill_form", args: { tabId: required.context.tabId, fields } });
}

export const attachInSidebar = "attach the file in the AINSEP sidebar for this tab, then upload its staged id";

function upload(required: { action: Of<"upload">; context: Context; localFiles?: readonly string[] }): Outcome<ToolCall> {
  const { action, context, localFiles } = required;
  const args = { tabId: context.tabId, ref: action.ref };
  const fileIds = action.files.flatMap(file => "stagedId" in file ? [file.stagedId] : []);
  if (fileIds.length === action.files.length) return ok({ name: "browser_upload", args: { ...args, fileIds } });
  if (fileIds.length) return unsupported({ detail: "Upload Media files and sidebar files in separate calls." });
  if (localFiles?.length !== action.files.length || !localFiles.every(isAbsolute)) {
    return browserRefusal({ reason: "needs_user", detail: attachInSidebar });
  }
  return ok({ name: "browser_upload", args: { ...args, paths: localFiles } });
}

function download(required: { action: Of<"download">; context: Context }): Outcome<ToolCall> {
  const { action, context } = required;
  if (action.pdf) return chromeOnly({ context, call: { name: "browser_pdf", args: { tabId: context.tabId } } });
  if (action.url === undefined) return unsupported({ detail: "AINSEP saves a file from its URL on the shared site; it cannot capture a download a click starts" });
  return ok({ name: "browser_download", args: { tabId: context.tabId, url: action.url } });
}

function click(required: { action: Of<"click">; context: Context }): Outcome<ToolCall> {
  const { action, context } = required;
  const args = { tabId: context.tabId, ref: action.ref };
  if (action.button === "left") return ok({ name: "browser_click", args, armDialog: !context.firefox });
  return chromeOnly({ context, call: { name: "browser_click", args: { ...args, gesture: action.button }, armDialog: true } });
}

function clickAt(required: { action: Of<"click_at">; context: Context }): Outcome<ToolCall> {
  const { action, context } = required;
  if (action.screenshotId === undefined) return unsupported({ detail: "AINSEP clicks coordinates on an approved screenshot; pass its screenshotId" });
  return chromeOnly({ context, call: { name: "browser_pointer", args: { tabId: context.tabId, screenshotId: action.screenshotId, gesture: "click", point: { x: action.x, y: action.y } } } });
}

/** Maps one port action to its AINSEP tool. resize and script have no AINSEP tool and are never declared.
 * @complexity O(fields) */
export function planAct(required: { action: BrowserAction; context: Context; localFiles?: readonly string[] }): Outcome<ToolCall> {
  const { action, context } = required;
  const tabId = context.tabId;
  switch (action.kind) {
    case "click": return click({ action, context });
    case "type": return action.text.length > maxText ? unsupported({ detail: "AINSEP types at most 2048 characters" }) : ok({ name: "browser_type", args: { tabId, ref: action.ref, text: action.text } });
    case "select": return ok({ name: "browser_select", args: { tabId, ref: action.ref, label: action.label } });
    case "check": return ok({ name: "browser_check", args: { tabId, ref: action.ref, checked: action.checked } });
    case "press": return press({ action, context });
    case "hover": return chromeOnly({ context, call: { name: "browser_hover", args: { tabId, ref: action.ref } } });
    case "fill_form": return fillForm({ action, context });
    case "dialog": return chromeOnly({ context, call: { name: "browser_dialog", args: { tabId, action: action.action, ...(action.action === "accept" && action.text !== undefined ? { text: action.text } : {}) } } });
    case "upload": return upload({ action, context, localFiles: required.localFiles });
    case "download": return download({ action, context });
    case "click_at": return clickAt({ action, context });
    case "drag": return chromeOnly({ context, call: { name: "browser_drag", args: { tabId, ref: action.ref, targetRef: action.targetRef } } });
    case "resize": case "script": return unsupported({ detail: "AINSEP has no " + action.kind + " tool" });
  }
}

/** Every element ref an action names (all must come from the tab's latest snapshot). */
export function refsOf(required: { action: BrowserAction }): string[] {
  const { action } = required;
  const own = ["ref" in action ? action.ref : undefined, "targetRef" in action ? action.targetRef : undefined];
  const fields = action.kind === "fill_form" ? action.fields.map(field => field.ref) : [];
  return [...own, ...fields].filter((ref): ref is string => typeof ref === "string");
}
