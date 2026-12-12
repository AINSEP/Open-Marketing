import { z } from "zod";
import { idSchema } from "../values/index.js";
import type { AppError, CallOptions, Outcome } from "../values/index.js";

/** Opaque per-snapshot ref; the backend maps it to its native ref. Any action or navigation makes it stale. */
export const browserRefSchema = z.string().regex(/^[A-Za-z0-9:_.-]{1,64}$/);
export const browserTabIdSchema = z.string().regex(/^[A-Za-z0-9:_-]{1,64}$/);
const webUrl = z.url({ protocol: /^https?$/ }).max(2048);
const tabId = browserTabIdSchema; const ref = browserRefSchema;

/** Mandatory items a backend cannot do yet. Empty means full. Ops for listed items are hidden from the agent. */
export const browserMandatorySchema = z.enum(["popups", "frames", "shadow_dom", "screenshot", "dialogs", "hover", "upload", "download", "handoff"]);
export const browserCapabilitiesSchema = z.strictObject({
  contract: z.literal(1),
  label: z.string().min(1).max(80),                        // shown in Settings, never branched on
  missing: z.array(browserMandatorySchema).max(9),
  upload: z.enum(["host_files", "user_staged"]),           // OM media → local path, or the user stages files in the browser
  download: z.enum(["host_folder", "browser_downloads"]),  // OM ingests the file, or it lands in the browser's folder
  approvesActionsItself: z.boolean(),                      // backend shows its own per-action prompt
  optional: z.strictObject({ coordinates: z.boolean(), profiles: z.boolean(), script: z.boolean(), devtools: z.boolean(),
    dragDrop: z.boolean(), resize: z.boolean(), recording: z.boolean(), batch: z.boolean() }),
});
export type BrowserCapabilities = z.infer<typeof browserCapabilitiesSchema>;

export const browserTabSchema = z.strictObject({ tabId, url: webUrl.or(z.literal("about:blank")), title: z.string().max(512),
  active: z.boolean(), openerTabId: tabId.optional(), controller: z.enum(["agent", "user"]), dialogOpen: z.boolean() });
export type BrowserTab = z.infer<typeof browserTabSchema>;

/** Tabs + navigation (read policy: crons may navigate to read). */
export const browserTabsRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("list") }),
  z.strictObject({ op: z.literal("open"), url: webUrl.optional(), profile: idSchema.optional() }),
  z.strictObject({ op: z.literal("switch"), tabId }),
  z.strictObject({ op: z.literal("close"), tabId }),
  z.strictObject({ op: z.literal("release"), tabId }),
  z.strictObject({ op: z.literal("navigate"), tabId, url: webUrl }),
  z.strictObject({ op: z.literal("history"), tabId, direction: z.enum(["back", "forward", "reload"]) }),
]);
export type BrowserTabsRequest = z.infer<typeof browserTabsRequestSchema>;
export type BrowserTabsResult = { readonly tabs: readonly BrowserTab[] };

/** Shared by wait, verify and act.expect (sent → confirmed). */
export const browserConditionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.enum(["text_present", "text_absent"]), text: z.string().min(1).max(160) }),
  z.strictObject({ kind: z.literal("element"), ref, state: z.enum(["visible", "hidden", "enabled", "disabled", "checked", "unchecked"]) }),
  z.strictObject({ kind: z.literal("value"), ref, value: z.string().max(2048) }),
  z.strictObject({ kind: z.literal("url_contains"), text: z.string().min(1).max(512) }),
]);
export type BrowserCondition = z.infer<typeof browserConditionSchema>;

export const browserLookRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("snapshot"), tabId, includeText: z.boolean().default(false) }),
  z.strictObject({ op: z.literal("find"), tabId, query: z.string().min(1).max(160), role: z.string().max(40).optional() }),
  z.strictObject({ op: z.literal("element"), tabId, ref }),
  z.strictObject({ op: z.literal("screenshot"), tabId, ref: ref.optional(), fullPage: z.boolean().default(false), mask: z.array(ref).max(64).default([]) }),
  z.strictObject({ op: z.literal("wait"), tabId, until: browserConditionSchema, timeoutMs: z.number().int().min(50).max(15000) }),
  z.strictObject({ op: z.literal("verify"), tabId, condition: browserConditionSchema }),
  z.strictObject({ op: z.literal("scroll"), tabId, ref: ref.optional(), direction: z.enum(["up", "down", "left", "right"]), pixels: z.number().int().min(1).max(4000) }),
]);
export type BrowserLookRequest = z.infer<typeof browserLookRequestSchema>;

/** Element facts the core needs for masking and commit classification. Names are untrusted page text.
 * Form fields carry their raw attributes (type, autocomplete, name, id) so the core can find secret fields itself. */
export const browserElementSchema = z.strictObject({ ref, role: z.string().max(40), name: z.string().max(512), tag: z.string().max(32),
  inputType: z.string().max(32).optional(), autocomplete: z.string().max(64).optional(), fieldName: z.string().max(128).optional(), fieldId: z.string().max(128).optional(),
  submitsForm: z.boolean(), frameOrigin: z.string().max(512), disabled: z.boolean() });
export type BrowserElement = z.infer<typeof browserElementSchema>;
/** outline: one element per line, each element line containing `[ref=<ref>]`; a field's value, if shown, is on that line.
 * fields: EVERY form field in the snapshot (secret-looking ones first when over 200); the core masks secret values in outline. */
export const browserSnapshotSchema = z.strictObject({ snapshotId: idSchema, url: z.string().max(2048), title: z.string().max(512),
  outline: z.string().max(40960), text: z.string().max(16384).optional(), fields: z.array(browserElementSchema).max(200),
  frames: z.array(z.strictObject({ origin: z.string().max(512), shared: z.boolean() })).max(32), truncated: z.boolean() });
export type BrowserSnapshot = z.infer<typeof browserSnapshotSchema>;
export type BrowserLookResult =
  | { readonly op: "snapshot"; readonly snapshot: BrowserSnapshot }
  | { readonly op: "find"; readonly matches: readonly BrowserElement[] }
  | { readonly op: "element"; readonly element: BrowserElement }
  | { readonly op: "screenshot"; readonly image: { readonly mime: "image/jpeg" | "image/png"; readonly bytes: Uint8Array }; readonly screenshotId?: string }
  | { readonly op: "wait" | "verify"; readonly passed: boolean }
  | { readonly op: "scroll" };

/** Page interactions. Optional kinds are offered only when declared. */
export const browserActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("click"), ref, button: z.enum(["left", "right", "double"]).default("left") }),
  z.strictObject({ kind: z.literal("type"), ref, text: z.string().max(4096) }),           // never presses Enter
  z.strictObject({ kind: z.literal("select"), ref, label: z.string().min(1).max(160) }),
  z.strictObject({ kind: z.literal("check"), ref, checked: z.boolean() }),
  z.strictObject({ kind: z.literal("press"), ref: ref.optional(), key: z.string().regex(/^[A-Za-z0-9+]{1,24}$/) }),
  z.strictObject({ kind: z.literal("hover"), ref }),
  z.strictObject({ kind: z.literal("fill_form"), fields: z.array(z.strictObject({ ref, text: z.string().max(4096).optional(),
    label: z.string().max(160).optional(), checked: z.boolean().optional() })).min(1).max(6) }),
  z.strictObject({ kind: z.literal("dialog"), action: z.enum(["accept", "dismiss"]), text: z.string().max(500).optional() }),
  z.strictObject({ kind: z.literal("upload"), ref, files: z.array(z.union([z.strictObject({ mediaId: idSchema }), z.strictObject({ stagedId: idSchema })])).min(1).max(4) }),
  z.strictObject({ kind: z.literal("download"), ref: ref.optional(), url: webUrl.optional(), pdf: z.boolean().default(false) }),
  z.strictObject({ kind: z.literal("click_at"), x: z.number().int().min(0).max(32767), y: z.number().int().min(0).max(32767), screenshotId: idSchema.optional() }),
  z.strictObject({ kind: z.literal("drag"), ref, targetRef: ref }),
  z.strictObject({ kind: z.literal("resize"), width: z.number().int().min(320).max(3840), height: z.number().int().min(320).max(2160) }),
  z.strictObject({ kind: z.literal("script"), source: z.string().min(1).max(8192) }),
]);
export type BrowserAction = z.infer<typeof browserActionSchema>;

export const postingAccountSchema = z.strictObject({ handle: z.string().trim().min(1).max(160), label: z.string().trim().min(1).max(160) });
export type PostingAccount = z.infer<typeof postingAccountSchema>;
const postingContentSchema = z.strictObject({ destination: z.string().min(1).max(1024), content: z.string().max(16384),
  media: z.array(z.string().min(1).max(255)).max(20) });
export const postGuardName = "om_post_guard";
export const postGuardSchema = postingContentSchema.extend({ origin: webUrl.refine(value => URL.canParse(value) && new URL(value).origin === value, "Use the site origin without a path"),
  observedAccount: postingAccountSchema.nullable(), recheck: z.boolean().optional() });
export type PostGuardRequest = z.infer<typeof postGuardSchema>;

/** The exact review path for post, send and delete, including commit-like dialog confirms.
 * label must equal the target's accessible name, or the open dialog's message for a dialog action (preflight). */
export const browserCommitSchema = z.strictObject({ tabId,
  action: z.discriminatedUnion("kind", [browserActionSchema.options[0], browserActionSchema.options[4], browserActionSchema.options[7], browserActionSchema.options[13]]),
  kind: z.enum(["post", "send", "publish", "spend", "submit", "delete", "script", "credential"]), label: z.string().min(1).max(160), summary: z.string().min(1).max(500),
  posting: postingContentSchema.extend({ accountRef: ref }).optional(),
  expect: browserConditionSchema.optional() });
export type BrowserCommit = z.infer<typeof browserCommitSchema>;

/** sent = input dispatched; confirmed = an expected condition held afterwards; unknown = never retry blindly. */
export const browserActReceiptSchema = z.strictObject({
  status: z.enum(["sent", "confirmed", "unknown"]),
  observed: z.strictObject({ url: z.string().max(2048).optional(), navigated: z.boolean(), newTabId: tabId.optional(),
    dialog: z.strictObject({ type: z.enum(["alert", "confirm", "prompt", "beforeunload"]), message: z.string().max(1024) }).optional(),
    download: z.strictObject({ name: z.string().max(255), bytes: z.number().int().nonnegative(), mediaId: idSchema.optional() }).optional(),
    scriptResult: z.json().optional() }),
});
export type BrowserActReceipt = z.infer<typeof browserActReceiptSchema>;

export const browserHandoffRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("request"), tabId, reason: z.enum(["sign_in", "code", "payment", "captcha", "consent", "manual"]),
    instructions: z.string().max(240).optional() }),
  z.strictObject({ op: z.literal("status"), tabId }),
  z.strictObject({ op: z.literal("resume"), tabId }),   // direct owner or fresh exact owner approval
]);
export type BrowserHandoffRequest = z.infer<typeof browserHandoffRequestSchema>;
export const browserHandoffStateSchema = z.strictObject({ tabId, state: z.enum(["agent", "waiting_for_user", "resumed"]),
  title: z.string().trim().min(1).max(512).optional() });
export type BrowserHandoffState = z.infer<typeof browserHandoffStateSchema>;

export type BrowserCredentialElement = { selector: string; label?: never } | { label: string; selector?: never };

/** Mechanical driver; all policy lives in features/browser. Never throws: failures are Outcome errors. Construction is inert. */
export interface BrowserDriver {
  capabilities(required: Record<string, never>): BrowserCapabilities;
  tabs(required: BrowserTabsRequest, optional?: CallOptions): Promise<Outcome<BrowserTabsResult>>;
  look(required: BrowserLookRequest, optional?: CallOptions): Promise<Outcome<BrowserLookResult>>;
  /** localFiles: resolved by the core for host_files backends (one path per upload file, same order). */
  act(required: { tabId: string; action: BrowserAction; localFiles?: readonly string[]; protectResult?: true }, optional?: CallOptions): Promise<Outcome<BrowserActReceipt>>;
  /** Optional host-only read. The sink runs only after all elements resolve on the expected main document. */
  captureCredential?(required: { tabId: string; origin: string; elements: readonly BrowserCredentialElement[];
    seal(required: { values: readonly string[] }, optional?: CallOptions): Promise<Outcome<void>> }, optional?: CallOptions): Promise<Outcome<void>>;
  handoff(required: BrowserHandoffRequest, optional?: CallOptions): Promise<Outcome<BrowserHandoffState>>;
  /** Abort in-flight calls and drop all refs; tabs stay open. */
  stop(required: Record<string, never>): Promise<Outcome<void>>;
  dispose(required: Record<string, never>): Promise<void>;
}

export const browserRefusalSchema = z.enum(["stale_ref", "needs_user", "commit_required", "dialog_open", "site_blocked",
  "stopped", "attended_only", "unsupported", "tab_gone", "sensitive_field", "label_mismatch"]);
export type BrowserRefusal = z.infer<typeof browserRefusalSchema>;
const refusalCode = { stale_ref: "conflict", needs_user: "forbidden", commit_required: "forbidden", dialog_open: "conflict",
  site_blocked: "forbidden", stopped: "cancelled", attended_only: "forbidden", unsupported: "not_implemented",
  tab_gone: "conflict", sensitive_field: "forbidden", label_mismatch: "conflict" } as const satisfies Record<BrowserRefusal, AppError["code"]>;
/** Message starts "browser.<reason>" so the agent and tests can branch on it. @example return browserRefusal({ reason: "stale_ref" }); */
export function browserRefusal<T>(required: { reason: BrowserRefusal; detail?: string }): Outcome<T> {
  const message = ("browser." + required.reason + (required.detail ? ": " + required.detail : "")).slice(0, 1024);
  return { ok: false, error: { code: refusalCode[required.reason], message, retryable: required.reason === "stale_ref" } };
}

const settingName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const settingText = z.string().min(1).max(256);
/** One owner-entered backend option, rendered in Settings → Browser. Values are plain strings. */
export const browserDriverSettingFieldSchema = z.strictObject({ name: settingName, label: settingText, kind: z.enum(["string", "enum"]),
  values: z.array(z.string().min(1).max(64)).min(1).max(16).optional(), default: z.string().max(1024).optional(),
  required: z.boolean().optional(), hint: z.string().max(512).optional(), hidden: z.boolean().optional() })
  .refine(field => (field.kind === "enum") === (field.values !== undefined), "enum fields need values")
  .refine(field => field.default === undefined || !field.values || field.values.includes(field.default), "default must be one of values");
export type BrowserDriverSettingField = z.infer<typeof browserDriverSettingFieldSchema>;
const driverExport = z.string().regex(/^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/);
const browserCompanionSchema = z.strictObject({ name: settingText,
  installUrl: z.url({ protocol: /^https$/ }).max(2048).refine(value => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return !url.username && !url.password;
  }) });
/** A plugin's browser backend declaration. The module is contained in the package; declaration grants no execution authority.
 * @example browserDriverDescriptorSchema.safeParse({ id: "example_browser", label: "Example", module: "x/dist/index.mjs", export: "createBrowserBackend", contract: 1, hostPorts: ["openChannel"], settings: { fields: [] } }) */
export const browserDriverDescriptorSchema = z.strictObject({ id: idSchema, label: settingText,
  module: z.string().min(1).max(1024).regex(/^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^\\:\x00-\x1f]+\.mjs$/), export: driverExport,
  contract: z.literal(1), hostPorts: z.array(z.enum(["openChannel", "openCdpRelay"])).max(4), companionProbe: driverExport.optional(),
  companion: browserCompanionSchema.optional(),
  settings: z.strictObject({ fields: z.array(browserDriverSettingFieldSchema).max(8)
    .refine(fields => new Set(fields.map(field => field.name)).size === fields.length, "field names must be unique") }) });
export type BrowserDriverDescriptor = z.infer<typeof browserDriverDescriptorSchema>;
/** Parse browser declarations alongside other extension fields; sibling keys are accepted and stripped. */
export const browserManifestExtensionSchema = z.object({ browserDrivers: z.array(browserDriverDescriptorSchema).max(4).optional() });
export type BrowserManifestExtension = z.infer<typeof browserManifestExtensionSchema>;

/** Owner wire shapes for Studio's Browser page (GET /api/browser/state, /backends, /backend). Studio never imports the feature package. */
export const browserSiteModeWireSchema = z.enum(["read", "block"]);
export const browserOwnerStateSchema = z.strictObject({
  settings: z.strictObject({ backendPluginId: z.string().min(1).max(256).nullable(), sites: z.record(z.string().min(1).max(512), browserSiteModeWireSchema), stopped: z.boolean() }),
  tabs: z.array(z.strictObject({ tabId, origin: z.string().max(512).nullable(), controller: z.enum(["agent", "user"]) })).max(100),
});
export type BrowserOwnerState = z.infer<typeof browserOwnerStateSchema>;
export const browserCompanionInstallationSchema = z.enum(["installed", "missing", "unavailable"]);
export type BrowserCompanionInstallation = z.infer<typeof browserCompanionInstallationSchema>;
export const browserBackendListSchema = z.strictObject({ items: z.array(z.strictObject({ pluginId: idSchema, label: settingText,
  companion: browserCompanionSchema.optional(), installation: browserCompanionInstallationSchema.optional() })).max(100) });
export type BrowserBackendList = z.infer<typeof browserBackendListSchema>;
export const browserBackendFormSchema = z.strictObject({ pluginId: idSchema, id: idSchema, label: settingText,
  fields: z.array(browserDriverSettingFieldSchema).max(8), values: z.record(z.string(), z.string().max(1024)) });
export type BrowserBackendForm = z.infer<typeof browserBackendFormSchema>;
