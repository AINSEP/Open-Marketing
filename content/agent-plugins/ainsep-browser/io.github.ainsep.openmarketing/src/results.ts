import { z } from "zod";
import { browserRefusal } from "@open-marketing/contracts";
import type { AppError, BrowserActReceipt, BrowserElement, BrowserRefusal, BrowserSnapshot, BrowserTab, Outcome } from "@open-marketing/contracts";

/** AINSEP 0.6.0 result shapes this plugin reads (apps/chrome-extension/lib/controller.js). Everything else is ignored. */
const text = (required: { max: number }) => z.string().transform(value => value.slice(0, required.max));
export const tabsResultSchema = z.object({ tabs: z.array(z.object({ tabId: z.number().int().positive(), url: z.string() })).max(200) });
const snapshotElementSchema = z.object({ ref: z.string().regex(/^[A-Za-z0-9:_.-]{1,64}$/), role: text({ max: 40 }), label: text({ max: 512 }), disabled: z.boolean(),
  manual: z.boolean().optional(), checked: z.union([z.boolean(), z.literal("mixed")]).optional(), options: z.array(z.string()).max(12).optional() });
export const snapshotResultSchema = z.object({ frames: z.array(z.object({ url: z.string(), title: text({ max: 512 }).optional(),
  elements: z.array(snapshotElementSchema).max(100), omitted: z.boolean().optional(), text: text({ max: 4096 }).optional() })).min(1).max(8),
  skippedFrames: z.number().int().nonnegative().optional() });
export type AinsepSnapshot = z.infer<typeof snapshotResultSchema>;
export const elementResultSchema = z.object({ element: z.object({ tag: text({ max: 32 }), role: text({ max: 40 }), label: text({ max: 512 }), disabled: z.boolean(),
  manual: z.boolean().optional(), inputType: text({ max: 32 }).optional() }) });
export const conditionResultSchema = z.object({ conditionMet: z.boolean() });
export const receiptResultSchema = z.object({ dispatched: z.union([z.boolean(), z.enum(["queued", "unknown"])]).optional(),
  requiresDialog: z.boolean().optional(), complete: z.boolean().optional(), entries: z.array(z.unknown()).max(6).optional(), error: z.string().optional() });
export const dialogStatusSchema = z.object({ dialog: z.object({ type: z.enum(["alert", "confirm", "prompt", "beforeunload", "unshared"]), message: text({ max: 1024 }) }).nullable() });
export const downloadResultSchema = z.object({ filename: z.string(), bytes: z.number().int().nonnegative() });
export const handoffResultSchema = z.object({ status: z.enum(["waiting_for_user", "ready"]) });
export const openResultSchema = z.object({ tabId: z.number().int().positive(), shared: z.boolean().optional() });
export const screenshotResultSchema = z.object({ screenshotId: z.string().min(1).max(256).optional() });

/** Parse at the boundary: an unexpected AINSEP shape is an explicit protocol error, never a guess. */
export function parse<T>(required: { schema: z.ZodType<T>; value: unknown }): Outcome<T> {
  const parsed = required.schema.safeParse(required.value);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: { code: "protocol_mismatch", message: "Unexpected AINSEP result shape.", retryable: false } };
}

export type Refusal = { reason: BrowserRefusal; detail?: string } | "not_shared" | { error: AppError };
const shareSite = "share that site in the AINSEP sidebar";
/** AINSEP errors are plain text; order matters (first match wins). Unmatched text stays a bounded `unavailable` error. */
const errorRules: readonly [RegExp, Refusal][] = [
  [/dialog directly/i, { reason: "needs_user", detail: "handle the dialog in the browser" }],
  [/Handle the Chrome dialog/i, { reason: "dialog_open" }],
  [/waiting for you to resume/i, { reason: "needs_user", detail: "the user has the tab; they choose Resume in the AINSEP sidebar" }],
  [/not shared with your session|tab was released/i, "not_shared"],
  [/changed sites|access was revoked|limited to the shared site|shared origin/i, { reason: "needs_user", detail: shareSite }],
  [/Stale or unknown|no longer available|element changed|target changed|fresh snapshot|page changed|page or session changed|still changing/i, { reason: "stale_ref" }],
  [/sensitive|manually|manual interaction/i, { reason: "sensitive_field" }],
  [/Select files again|attachments changed/i, { reason: "needs_user", detail: "attach the files again in the AINSEP sidebar" }],
  [/declined|cancelled|timed out/i, { reason: "needs_user", detail: "the action was not approved in the AINSEP sidebar" }],
  [/unavailable in (Firefox|this browser)/i, { reason: "unsupported" }],
  [/connect the (local )?companion|disconnected|too many connected/i, { reason: "needs_user", detail: "open the AINSEP sidebar and connect the companion" }],
  [/tool call in progress/i, { error: { code: "conflict", message: "AINSEP is busy with this tab.", retryable: true } }],
];

export function refusalFor(required: { message: string }): Refusal {
  const rule = errorRules.find(([pattern]) => pattern.test(required.message));
  return rule ? rule[1] : { error: { code: "unavailable", message: ("AINSEP: " + required.message).slice(0, 300), retryable: false } };
}

export function fromRefusal<T>(required: { refusal: Exclude<Refusal, "not_shared"> }): Outcome<T> {
  return "error" in required.refusal ? { ok: false, error: required.refusal.error } : browserRefusal(required.refusal);
}

export function tabIdOf(required: { tabId: string }): number | undefined {
  return /^[1-9][0-9]{0,15}$/.test(required.tabId) ? Number(required.tabId) : undefined;
}

export function toTab(required: { tab: { tabId: number; url: string }; controller: "agent" | "user"; dialogOpen: boolean }): BrowserTab {
  const url = /^https?:\/\//.test(required.tab.url) && URL.canParse(required.tab.url) ? required.tab.url.slice(0, 2048) : "about:blank";
  return { tabId: String(required.tab.tabId), url, title: "", active: false, controller: required.controller, dialogOpen: required.dialogOpen };
}

function originOf(required: { url: string }): string {
  return URL.canParse(required.url) ? new URL(required.url).origin.slice(0, 512) : "";
}

/** AINSEP hides a sensitive field's identity (label "Sensitive field", manual: true). It is reported as a password input so the
 * core masks it and refuses typing; AINSEP refuses those actions anyway. */
function element(required: { item: z.infer<typeof snapshotElementSchema>; origin: string }): BrowserElement {
  const { item } = required;
  return { ref: item.ref, role: item.role, name: item.label, tag: "", submitsForm: false, frameOrigin: required.origin, disabled: item.disabled,
    ...(item.manual ? { inputType: "password" } : {}) };
}

function line(required: { item: z.infer<typeof snapshotElementSchema>; indent: string }): string {
  const { item } = required;
  const state = [item.checked === undefined ? "" : ` [checked=${String(item.checked)}]`, item.disabled ? " [disabled]" : "",
    item.options ? ` options: ${item.options.join(", ")}` : ""].join("");
  return `${required.indent}- ${item.role} "${item.label.replace(/"/g, "'")}" [ref=${item.ref}]${state}`;
}

/** One outline line per element (`- role "label" [ref=…]`); embedded frames are nested under a `frame` line. */
export function toSnapshot(required: { snapshot: AinsepSnapshot; snapshotId: string }): BrowserSnapshot {
  const [main, ...embedded] = required.snapshot.frames;
  const frames = required.snapshot.frames.map(frame => ({ frame, origin: originOf({ url: frame.url }) }));
  const outline = frames.flatMap(({ frame, origin }, index) => [
    ...(index === 0 ? [] : [`- frame "${origin}"`]),
    ...frame.elements.map(item => line({ item, indent: index === 0 ? "" : "  " })),
  ]).join("\n");
  const textParts = required.snapshot.frames.map(frame => frame.text).filter((part): part is string => Boolean(part));
  const truncated = required.snapshot.frames.some(frame => frame.omitted) || (required.snapshot.skippedFrames ?? 0) > 0;
  return { snapshotId: required.snapshotId, url: main!.url.slice(0, 2048), title: main!.title ?? "", outline: outline.slice(0, 40960),
    text: textParts.length ? textParts.join("\n").slice(0, 16384) : undefined,
    fields: frames.flatMap(({ frame, origin }) => frame.elements.map(item => element({ item, origin }))).slice(0, 200),
    frames: embedded.map(frame => ({ origin: originOf({ url: frame.url }), shared: true })), truncated };
}

/** Element facts from browser_element, merged over the snapshot entry (which knows the frame). */
export function toElement(required: { read: z.infer<typeof elementResultSchema>["element"]; known: BrowserElement }): BrowserElement {
  const { read, known } = required;
  const inputType = read.manual ? "password" : read.inputType;
  return { ...known, role: read.role, name: read.label, tag: read.tag, disabled: read.disabled,
    submitsForm: inputType === "submit" || inputType === "image" || (read.tag === "button" && /^submit$/i.test(read.label)), ...(inputType ? { inputType } : {}) };
}

/** dispatched true/false → sent; queued/unknown or a missing flag → unknown (never retried blindly). AINSEP never confirms. */
export function toReceipt(required: { result: z.infer<typeof receiptResultSchema>; observed?: Partial<BrowserActReceipt["observed"]> }): BrowserActReceipt {
  const { dispatched, complete } = required.result;
  const sent = typeof dispatched === "boolean" || complete === true;
  return { status: sent && complete !== false ? "sent" : "unknown", observed: { navigated: false, ...required.observed } };
}
