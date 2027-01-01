import { z } from "zod";
import { epochSchema, idSchema } from "../values/index.js";
import type { AppError, CallOptions, Outcome } from "../values/index.js";

/** Opaque per-snapshot ref; the backend maps it to its native ref. Any action or navigation makes it stale. */
export const browserRefSchema = z.string().regex(/^[A-Za-z0-9:_.-]{1,64}$/).describe("Fresh element reference from the current page snapshot.");
export const browserTabIdSchema = z.string().regex(/^[A-Za-z0-9:_-]{1,64}$/).describe("Browser tab ID from the managed tab list.");
const webUrl = z.url({ protocol: /^https?$/ }).max(2048);
const tabId = browserTabIdSchema; const ref = browserRefSchema;

/** Mandatory items a backend cannot do yet. Empty means full. Ops for listed items are hidden from the agent. */
export const browserMandatorySchema = z.enum(["popups", "frames", "shadow_dom", "screenshot", "dialogs", "hover", "upload", "download", "handoff"]);
export const browserCapabilitiesSchema = z.strictObject({
  contract: z.literal(1),
  label: z.string().min(1).max(80),                        // shown in Settings, never branched on
  missing: z.array(browserMandatorySchema).max(9),
  upload: z.enum(["host_files", "user_staged"]),           // OM media → local path, or the user stages files in the browser
  stagedUploads: z.boolean().optional(),                  // host_files backends may also accept staged IDs in separate calls
  uploadsReadBeforeReply: z.boolean().optional(),         // backend reads upload bytes before replying, so copies can be deleted at once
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
  z.strictObject({ op: z.literal("list").describe("List managed tabs.") }),
  z.strictObject({ op: z.literal("open").describe("Open a new tab."), url: webUrl.optional().describe("Page to open. Omit for a blank tab."), profile: idSchema.optional().describe("Optional browser profile for the tab.") }),
  z.strictObject({ op: z.literal("switch").describe("Make a tab active."), tabId }),
  z.strictObject({ op: z.literal("close").describe("Close the selected tab."), tabId }),
  z.strictObject({ op: z.literal("release").describe("Release the selected tab."), tabId }),
  z.strictObject({ op: z.literal("navigate").describe("Go to a URL in this tab."), tabId, url: webUrl.describe("HTTP or HTTPS address to navigate to.") }),
  z.strictObject({ op: z.literal("history").describe("Move through tab history or reload."), tabId, direction: z.enum(["back", "forward", "reload"]).describe("History action to perform.") }),
]);
export type BrowserTabsRequest = z.infer<typeof browserTabsRequestSchema>;
export const browserRecentSiteLimit = 12;
export const browserRecentSitesSchema = z.array(z.strictObject({
  origin: z.url({ protocol: /^https?$/ }).max(320).refine(origin => URL.parse(origin)?.origin === origin),
  title: z.string().max(200),
  visitedAt: epochSchema,
})).max(browserRecentSiteLimit);
export type BrowserRecentSite = z.infer<typeof browserRecentSitesSchema>[number];
export type BrowserTabsResult = { readonly tabs: readonly BrowserTab[]; readonly recentSites?: readonly BrowserRecentSite[] };

/** Shared by wait, verify and act.expect (sent → confirmed). */
export const browserConditionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.enum(["text_present", "text_absent"]).describe("Check whether page text is present or absent."), text: z.string().min(1).max(160).describe("Page text to check.") }),
  z.strictObject({ kind: z.literal("element").describe("Check element state."), ref, state: z.enum(["visible", "hidden", "enabled", "disabled", "checked", "unchecked"]).describe("Expected element state.") }),
  z.strictObject({ kind: z.literal("value").describe("Check the current element value."), ref, value: z.string().max(2048).describe("Expected element value.") }),
  z.strictObject({ kind: z.literal("url_contains").describe("Check the current tab URL."), text: z.string().min(1).max(512).describe("Text expected in the tab URL.") }),
]);
export type BrowserCondition = z.infer<typeof browserConditionSchema>;

export const browserLookRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("snapshot").describe("Read an outline and optionally page text."), tabId, includeText: z.boolean().default(false).describe("Include available page text in the snapshot.") }),
  z.strictObject({ op: z.literal("find").describe("Find matching visible elements."), tabId, query: z.string().min(1).max(160).describe("Visible text or accessible name to find."), role: z.string().max(40).optional().describe("Filter matches by accessibility role.") }),
  z.strictObject({ op: z.literal("element").describe("Read one element by reference."), tabId, ref }),
  z.strictObject({ op: z.literal("screenshot").describe("Capture the page with selected elements masked."), tabId, ref: ref.optional().describe("Fresh element reference, if the operation targets one element."), fullPage: z.boolean().default(false).describe("Capture the full page rather than the visible viewport."), mask: z.array(ref).max(64).default([]).describe("Extra elements to mask, selected by fresh reference.") }),
  z.strictObject({ op: z.literal("wait").describe("Wait for the specified condition."), tabId, until: browserConditionSchema.describe("Condition that must become true."), timeoutMs: z.number().int().min(50).max(15000).describe("Maximum wait in milliseconds.") }),
  z.strictObject({ op: z.literal("verify").describe("Check the specified condition immediately."), tabId, condition: browserConditionSchema.describe("Condition to check now.") }),
  z.strictObject({ op: z.literal("scroll").describe("Move the page viewport."), tabId, ref: ref.optional().describe("Fresh element reference, if the operation targets one element."), direction: z.enum(["up", "down", "left", "right"]).describe("Direction to scroll."), pixels: z.number().int().min(1).max(4000).describe("Distance to scroll in pixels.") }),
]);
export type BrowserLookRequest = z.infer<typeof browserLookRequestSchema>;

/** Element facts the core needs for masking and commit classification. Names are untrusted page text.
 * Form fields carry their raw attributes (type, autocomplete, name, id) so the core can find secret fields itself. */
export const browserElementSchema = z.strictObject({ ref, role: z.string().max(40), name: z.string().max(512), tag: z.string().max(32),
  inputType: z.string().max(32).optional(), autocomplete: z.string().max(64).optional(), fieldName: z.string().max(128).optional(), fieldId: z.string().max(128).optional(),
  submitsForm: z.boolean(), enterSubmitsForm: z.boolean().optional(), formContext: z.string().max(512).optional(), dialogContext: z.string().max(512).optional(),
  frameOrigin: z.string().max(512), disabled: z.boolean() });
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
  z.strictObject({ kind: z.literal("click").describe("Click the referenced control."), ref, button: z.enum(["left", "right", "double"]).default("left").describe("Click variant. Defaults to a left click.") }),
  z.strictObject({ kind: z.literal("type").describe("Type into the referenced field."), ref, text: z.string().max(4096).describe("Text to type without pressing Enter.") }),           // never presses Enter
  z.strictObject({ kind: z.literal("select").describe("Choose a labeled option."), ref, label: z.string().min(1).max(160).describe("Visible label of the option to choose.") }),
  z.strictObject({ kind: z.literal("check").describe("Set a checkbox."), ref, checked: z.boolean().describe("Desired checked state.") }),
  z.strictObject({ kind: z.literal("press").describe("Press a key or chord."), ref: ref.optional().describe("Element reference when targeting a specific control."), key: z.string().regex(/^[A-Za-z0-9+]{1,24}$/).describe("Keyboard key or chord to press.") }),
  z.strictObject({ kind: z.literal("hover").describe("Hover over one element."), ref }),
  z.strictObject({ kind: z.literal("fill_form").describe("Fill the listed fields."), fields: z.array(z.strictObject({ ref, text: z.string().max(4096).optional().describe("Text to enter in this field."),
    label: z.string().max(160).optional().describe("Option label for a select field."), checked: z.boolean().optional().describe("Desired state for a checkbox field.") })).min(1).max(6).describe("Fields and values to fill, using current references.") }),
  z.strictObject({ kind: z.literal("dialog").describe("Respond to an open browser dialog."), action: z.enum(["accept", "dismiss"]).describe("How to respond to the open dialog."), text: z.string().max(500).optional().describe("Optional response for a text prompt.") }),
  z.strictObject({ kind: z.literal("upload").describe("Use selected files in an upload control."), ref, files: z.array(z.union([z.strictObject({ mediaId: idSchema.describe("ID of a file from the Media library.") }), z.strictObject({ stagedId: idSchema.describe("ID of a file staged in the browser.") })])).min(1).max(4).describe("Files to supply to the upload control.") }),
  z.strictObject({ kind: z.literal("download").describe("Download a file or capture a PDF."), ref: ref.optional().describe("Element reference when targeting a specific control."), url: webUrl.optional().describe("Source HTTP or HTTPS URL for the download."), pdf: z.boolean().default(false).describe("Capture a PDF when the backend supports it.") }),
  z.strictObject({ kind: z.literal("click_at").describe("Click a screenshot-relative position."), x: z.number().int().min(0).max(32767).describe("Horizontal position in pixels."), y: z.number().int().min(0).max(32767).describe("Vertical position in pixels."), screenshotId: idSchema.optional().describe("Identifier of the screenshot used for the click.") }),
  z.strictObject({ kind: z.literal("drag").describe("Drag the source element to a target."), ref, targetRef: ref.describe("Current reference of the drag destination.") }),
  z.strictObject({ kind: z.literal("resize").describe("Resize the browser viewport."), width: z.number().int().min(320).max(3840).describe("Viewport width in pixels."), height: z.number().int().min(320).max(2160).describe("Viewport height in pixels.") }),
  z.strictObject({ kind: z.literal("script").describe("Run a script on a backend that declares scripting."), source: z.string().min(1).max(8192).describe("Script source proposed for approval and execution.") }),
]);
export type BrowserAction = z.infer<typeof browserActionSchema>;

export const postingAccountSchema = z.strictObject({ handle: z.string().trim().min(1).max(160).describe("Exact account handle to compare on the site."), label: z.string().trim().min(1).max(160).describe("Account display label.") });
export type PostingAccount = z.infer<typeof postingAccountSchema>;
const postingContentSchema = z.strictObject({ destination: z.string().min(1).max(1024).describe("Exact recipient or place the content would go."), content: z.string().max(16384).describe("Exact text that will be posted or sent."),
  media: z.array(z.string().min(1).max(255)).max(20).describe("Exact names of media included in this action.") });
export const postGuardName = "om_post_guard";
export const postGuardSchema = postingContentSchema.extend({ origin: webUrl.refine(value => URL.canParse(value) && new URL(value).origin === value, "Use the site origin without a path").describe("Exact site origin of the browser account."),
  observedAccount: postingAccountSchema.nullable().describe("Currently observed account, or null if it cannot be confirmed."), recheck: z.boolean().optional().describe("Verify account and draft again using the recorded approval."), spends: z.boolean().optional().describe("True when the click spends money, such as starting or boosting an ad.") });
export type PostGuardRequest = z.infer<typeof postGuardSchema>;

/** The exact review path for post, send and delete, including commit-like dialog confirms.
 * label must equal the target's accessible name, or the open dialog's message for a dialog action (preflight). */
export const browserCommitSchema = z.strictObject({ tabId,
  action: z.discriminatedUnion("kind", [browserActionSchema.options[0], browserActionSchema.options[4], browserActionSchema.options[7], browserActionSchema.options[13]]),
  kind: z.enum(["post", "send", "publish", "spend", "submit", "delete", "script", "credential"]).describe("Final action category to review."), label: z.string().min(1).max(160).describe("Exact current button name or dialog message."), summary: z.string().min(1).max(500).describe("Plain-language summary of what the action will do."),
  posting: postingContentSchema.extend({ accountRef: ref.describe("Current reference identifying the signed-in account.") }).optional().describe("Exact posting details for the owner to review."),
  expect: browserConditionSchema.optional().describe("Optional condition to confirm after the committed action.") });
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
  z.strictObject({ op: z.literal("request").describe("Hand this tab to the owner."), tabId, reason: z.enum(["sign_in", "code", "payment", "captcha", "consent", "manual"]).describe("Reason the owner needs to take over."),
    instructions: z.string().max(240).optional().describe("One short instruction the owner should complete.") }),
  z.strictObject({ op: z.literal("status").describe("Read who currently controls the tab."), tabId }),
  z.strictObject({ op: z.literal("resume").describe("Return control to the assistant as owner."), tabId }),   // direct owner or fresh exact owner approval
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
  /** `list` and `element` keep existing refs usable; `snapshot` may replace them all.
   * live: read the element as the page shows it now, never a name remembered from the last snapshot. */
  look(required: BrowserLookRequest & { live?: true }, optional?: CallOptions): Promise<Outcome<BrowserLookResult>>;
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
/** A browser failure cause made safe for the server log: an address keeps only its scheme (its path, query
 * or sign-in part can be a secret, as a relay's is), labelled tokens are blanked and a home folder loses
 * the account name (the rest of a path stays, to show which browser binary was tried).
 * @complexity O(characters). */
export function browserLogCause({ text }: { text: string }): string {
  return text
    .replace(/\b([a-z][a-z0-9+.-]*):\/\/[^\s"'<>`)\]]+/gi, '$1://[removed]')
    .replace(/\?[^\s"'<>`?]*=[^\s"'<>`]*/g, '?[removed]')
    .replace(/\b(bearer)\s+[^\s"',;]+/gi, '$1 [removed]')
    .replace(/\b((?:access_|refresh_)?token|secret|password|cookie|api[-_]?key)(["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, '$1$2[removed]')
    .replace(/([\\/](?:Users|home)[\\/])[^\\/\n"'`:]+/g, '$1[removed]')
    .slice(0, 4000);
}

/** Message starts "browser.<reason>" so the agent and tests can branch on it. @example return browserRefusal({ reason: "stale_ref" }); */
export function browserRefusal<T>(required: { reason: BrowserRefusal; detail?: string }): Outcome<T> {
  const message = ("browser." + required.reason + (required.detail ? ": " + required.detail : "")).slice(0, 1024);
  return { ok: false, error: { code: refusalCode[required.reason], message, retryable: required.reason === "stale_ref" } };
}

const settingName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const settingText = z.string().min(1).max(256);
/** One owner-entered backend option, rendered in Settings → Browser. Values are plain strings. */
export const browserDriverSettingFieldSchema = z.object({ name: settingName, label: settingText, kind: z.enum(["string", "enum"]),
  values: z.array(z.string().min(1).max(64)).min(1).max(16).optional(), default: z.string().max(1024).optional(),
  required: z.boolean().optional(), hint: z.string().max(512).optional(), hidden: z.boolean().optional() })
  .refine(field => (field.kind === "enum") === (field.values !== undefined), "enum fields need values")
  .refine(field => field.default === undefined || !field.values || field.values.includes(field.default), "default must be one of values");
export type BrowserDriverSettingField = z.infer<typeof browserDriverSettingFieldSchema>;
const installUrl = z.url({ protocol: /^https$/ }).max(2048);
const driverExport = z.string().regex(/^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/);
/** A plugin's browser backend declaration. The module is contained in the package; declaration grants no execution authority.
 * @example browserDriverDescriptorSchema.safeParse({ id: "example_browser", label: "Example", module: "x/dist/index.mjs", export: "createBrowserBackend", contract: 1, hostPorts: ["openChannel"], settings: { fields: [] } }) */
export const browserDriverDescriptorSchema = z.object({ id: idSchema, label: settingText,
  module: z.string().min(1).max(1024).regex(/^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^\\:\x00-\x1f]+\.mjs$/), export: driverExport,
  contract: z.literal(1), hostPorts: z.array(z.enum(["openChannel", "openCdpRelay"])).max(4), companionProbe: driverExport.optional(), installUrl: installUrl.optional(),
  companionName: settingText.optional(),
  settings: z.object({ fields: z.array(browserDriverSettingFieldSchema).max(8)
    .refine(fields => new Set(fields.map(field => field.name)).size === fields.length, "field names must be unique") }) });
export type BrowserDriverDescriptor = z.infer<typeof browserDriverDescriptorSchema>;
/** Parse browser declarations alongside other extension fields; sibling keys are accepted and stripped. */
export const browserManifestExtensionSchema = z.object({ browserDrivers: z.array(browserDriverDescriptorSchema).max(4).optional() });

/** Owner wire shapes for Studio's Browser page (GET /api/browser/state, /backends, /backend). Studio never imports the feature package. */
export const browserSiteModeWireSchema = z.enum(["read", "block"]);
export const browserOwnerStateSchema = z.strictObject({
  settings: z.strictObject({ backendPluginId: z.string().min(1).max(256).nullable(), sites: z.record(z.string().min(1).max(512), browserSiteModeWireSchema), stopped: z.boolean() }),
  effectiveBackend: z.strictObject({ backendPluginId: idSchema.nullable(), reason: z.string().min(1).max(256) }).optional(),
  postingAccounts: z.record(postGuardSchema.shape.origin, postingAccountSchema).optional(),
  tabs: z.array(z.strictObject({ tabId, origin: z.string().max(512).nullable(), controller: z.enum(["agent", "user"]) })).max(100),
});
export type BrowserOwnerState = z.infer<typeof browserOwnerStateSchema>;
export const browserCompanionInstallationSchema = z.enum(["installed", "missing", "unavailable"]);
export type BrowserCompanionInstallation = z.infer<typeof browserCompanionInstallationSchema>;
export const browserBackendListSchema = z.strictObject({ items: z.array(z.strictObject({ pluginId: idSchema, label: settingText,
  installation: browserCompanionInstallationSchema.optional(), installUrl: installUrl.optional(), companionName: settingText.optional() })).max(100) });
export type BrowserBackendList = z.infer<typeof browserBackendListSchema>;
export const browserBackendFormSchema = z.strictObject({ pluginId: idSchema, id: idSchema, label: settingText,
  fields: z.array(browserDriverSettingFieldSchema).max(8), values: z.record(z.string(), z.string().max(1024)) });
export type BrowserBackendForm = z.infer<typeof browserBackendFormSchema>;

export { desktopCommandSchema, desktopHelloSchema, desktopMessageSchema } from "./desktop.js";
export type { DesktopCommand, DesktopMessage, DesktopRequest, DesktopEvent, DesktopHello } from "./desktop.js";
