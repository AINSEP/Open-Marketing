import { decimalToMicros } from "../metrics/index.js";
import { isCatalogEnvName } from '@jini-ai/core/provider-keys';
import { themePackCapability } from './theme-packs.js';
import { z } from "zod";
import { appErrorSchema, digestSchema, epochSchema, idSchema, localeSchema } from "../values/index.js";
import { effectCategorySchema } from "../capabilities/index.js";
export const navigationTargetSchema = z.enum(["workspaces", "creative", "media-library", "campaigns", "measure", "connections", "plugins", "activity", "settings"]);
/** Additive Studio routes; legacy navigation and exhaustive snapshot records stay unchanged. */
export const addonNavigationTargetSchema = z.enum(["/addons/plugins", "/addons/agent-plugins", "/addons/skills", "/addons/integrations"]);
export type AddonNavigationTarget = z.infer<typeof addonNavigationTargetSchema>;
/** Marketplace pages are placeholders until listings exist. */
export const marketplaceNavigationTargetSchema = z.enum(["/marketplace/creators", "/marketplace/sponsorships", "/marketplace/freelancers", "/marketplace/plugins"]);
export type MarketplaceNavigationTarget = z.infer<typeof marketplaceNavigationTargetSchema>;
/** Every page a user can open; assistant navigation accepts exactly this set (one schema, no second list). */
/** Pages the sidebar shows before they open: each renders a layout sketch and a Soon note. */
export const plannedNavigationTargetSchema = z.enum(["/connect", "/vidcut"]);
export type PlannedNavigationTarget = z.infer<typeof plannedNavigationTargetSchema>;

export const studioNavigationTargetSchema = z.union([navigationTargetSchema, addonNavigationTargetSchema, marketplaceNavigationTargetSchema, plannedNavigationTargetSchema, z.literal("appearance"), z.literal("observability"), z.literal("browser"), z.literal("playground"), z.literal("/chat"), z.literal("/ai-agents"), z.literal("/calendar"), z.literal("/automations"), z.literal("/slides"), z.literal("/docs"), z.literal("/spreadsheets"), z.literal("/pdf"), z.literal("/audience"), z.literal("/inbox"), z.literal("/reports"), z.enum(["/settings/forms", "/settings/brand", "/settings/messaging"])]);
export type StudioNavigationTarget = z.infer<typeof studioNavigationTargetSchema>;
/** The Scheduler agent plugin's trusted fragment, shown as the Automations page. */
export const schedulerPageSchema = z.strictObject({
  html: z.string().max(1_048_576),
  assets: z.array(z.string().regex(/^\/api\/addons\/v1\/scheduler-assets\/[A-Za-z0-9_./-]{1,300}$/).refine(path => !path.split("/").includes(".."), "Asset paths stay inside the plugin")).max(32),
});
export type SchedulerPage = z.infer<typeof schedulerPageSchema>;
/** The Calendar agent plugin's trusted fragment: inert HTML plus the asset URLs the server will serve for it. */
export const calendarPageSchema = z.strictObject({
  html: z.string().max(1_048_576),
  assets: z.array(z.string().regex(/^\/api\/addons\/v1\/calendar-assets\/[A-Za-z0-9_./-]{1,300}$/).refine(path => !path.split("/").includes(".."), "Asset paths stay inside the plugin")).max(32),
  /** The owner's configured zone, so the page shows the clock the assistant speaks in. */
  timeZone: z.string().min(1).max(100).optional(),
});
export type CalendarPage = z.infer<typeof calendarPageSchema>;
/** The Office agent plugin's trusted fragment and the asset URLs the server will serve for it. */
export const officePageSchema = z.strictObject({
  html: z.string().max(1_048_576),
  assets: z.array(z.string().regex(/^\/api\/addons\/v1\/office-assets\/[A-Za-z0-9_./-]{1,300}$/).refine(path => !path.split("/").includes(".."), "Asset paths stay inside the plugin")).max(64),
});
export type OfficePage = z.infer<typeof officePageSchema>;
/** Reads, version restores and spreadsheet save parts from the authenticated Office page. */
export const officeCommandSchema = z.strictObject({
  name: z.enum(["deck.get", "deck.list", "deck.history", "deck.restore", "deck.open", "deck.present", "deck.save", "deck.preview", "deck.capture", "deck.image", "deck.chart", "deck.export", "doc.list", "doc.get", "sheet.list", "sheet.get", "sheet.patch_part", "pdf.read", "pdf.inspect", "pdf.preview", "pdf.viewerAsset", "pdf.find", "office.library"]),
  input: z.record(z.string(), z.unknown()),
});
export type OfficeCommand = z.infer<typeof officeCommandSchema>;
export const officePayloadMaxBytes = 64 * 1024 * 1024;
/** A command's result: plain data, or an image or exported file as base64. */
export const officeReplySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("value"), value: z.unknown() }),
  z.strictObject({ kind: z.literal("bytes"), base64: z.string(), name: z.string().optional() }),
]);
export type OfficeReply = z.infer<typeof officeReplySchema>;
/** Frontend capabilities accepted on an authenticated Studio attachment. */
export const studioPageToolIds: readonly string[] = Object.freeze([
 'navigation.list', 'navigation.open', 'page.context', 'page.navigate', 'page.find_elements',
 'page.click', 'page.fill', 'page.select_option', 'page.highlight', 'page.scroll_to',
 'page.scroll', 'page.press_key', 'page.go_back', 'page.wait_for', themePackCapability,
]);
export const navigationActionSchema = z.strictObject({ kind: z.literal("navigate"), actionId: idSchema, target: studioNavigationTargetSchema });
export const navigationResultSchema = z.discriminatedUnion("status", [
 z.strictObject({ status: z.literal("requested"), actionId: idSchema }), z.strictObject({ status: z.literal("pending"), actionId: idSchema }),
 z.strictObject({ status: z.literal("completed"), actionId: idSchema, target: studioNavigationTargetSchema }), z.strictObject({ status: z.literal("failed"), actionId: idSchema, error: appErrorSchema }),
]);
export type NavigationTarget = z.infer<typeof navigationTargetSchema>;
export type NavigationAction = z.infer<typeof navigationActionSchema>;
export type NavigationResult = z.infer<typeof navigationResultSchema>;
export const approvalChoiceSchema = z.enum(["allow", "allow_chat", "always_allow", "cancel"]);
export const approvalReviewCopySchema = z.object({
    reviewTitle: z.string().trim().min(1).max(320).optional(),
    reviewFacts: z.array(z.strictObject({ label: z.string().trim().min(1).max(60), value: z.string().trim().min(1).max(2048) })).max(6).optional(),
});
export const confirmationCardSchema = z.strictObject({ cardId: idSchema, operationId: idSchema, argumentsDigest: digestSchema, arguments: z.record(z.string(), z.json()), allowedChoices: z.array(approvalChoiceSchema).min(1).max(4), expiresAt: epochSchema, classification: z.enum(["write", "destructive", "spend", "generation"]),
 decision: z.enum(["approved", "denied"]).optional(),
 /** Presentation only: what the action does cannot be taken back. Approval rules never read it. */
 irreversible: z.boolean().optional() }).extend(approvalReviewCopySchema.shape);
export const approvalResponseSchema = z.strictObject({ cardId: idSchema, operationId: idSchema, argumentsDigest: digestSchema, choice: approvalChoiceSchema });
export type ConfirmationCard = z.infer<typeof confirmationCardSchema>;
export type ApprovalResponse = z.infer<typeof approvalResponseSchema>;
export const mcpRequestSchema = z.strictObject({ jsonrpc: z.literal("2.0"), id: z.union([idSchema, z.number().int()]), method: z.enum(["initialize", "tools/list", "tools/call", "resources/list", "resources/read"]), params: z.record(z.string(), z.json()).default({}) });
/** Token counts and duration of one reply; a count the AI did not report stays absent.
 * Not strict on purpose: records saved by older versions carry more fields, which are dropped here. */
export const assistantUsageSchema = z.object({ kind: z.literal('usage'), inputTokens: z.number().int().nonnegative().optional(),
 outputTokens: z.number().int().nonnegative().optional(), durationMs: z.number().nonnegative().optional() });
export type AssistantUsage = z.infer<typeof assistantUsageSchema>;
export const assistantProviderSchema = idSchema;
export type AssistantProvider = z.infer<typeof assistantProviderSchema>;
/** Wire protocol supplied by the server from the selected provider declaration. */
export const modelProtocolSchema = z.enum(['anthropic', 'openai', 'google', 'azure']);
export type ModelProtocol = z.infer<typeof modelProtocolSchema>;
const reasoningOptionSchema = z.strictObject({ id: idSchema, label: z.string().min(1).max(80) });
export const cliProviderEnvNameSchema = z.string().max(128).refine(name => cliProviderEnvAllowed({ name }), 'Not an allowed provider credential name');
export const cliProviderIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const cliSavedKeyNameSchema = z.string().max(128).refine(name => cliSavedKeyNameAllowed({ name }), 'Not an allowed saved key name');
/** A provider key a CLI declaration accepts and whether the owner shares it. Names only, never values. */
const cliProviderKeyStatusSchema = z.strictObject({ provider: cliProviderIdSchema, env: cliProviderEnvNameSchema, shared: z.boolean() });
// Zod's scalar refinement ABI reuses exact nonnegative money validation; no price arithmetic here.
export const modelPrice = z.string().max(32).refine(value => decimalToMicros({ value, rounding: 'reject' }).ok);
const modelRates = z.strictObject({ inputUsdPerMTok: modelPrice, outputUsdPerMTok: modelPrice });
export const assistantModelSchema = z.strictObject({ pricing: modelRates.optional(), id: idSchema, label: z.string().min(1).max(80), reasoning: z.array(reasoningOptionSchema).max(8).optional() });
export const assistantCliSelectionSchema = z.strictObject({ model: idSchema, effort: idSchema.optional() });
const assistantRuntimeSchema = z.strictObject({
 fallbackReason: z.enum(['provider_key_missing', 'live_models_unavailable']).optional(),
 missingProviderEnv: z.array(cliProviderEnvNameSchema).max(16).optional(),
 discoveryPending: z.boolean().optional(), supportsSubagents: z.boolean().optional(), nativeBrowserLabel: z.string().min(1).max(80).optional(), mode: z.enum(['model', 'cli']).optional(), provider: assistantProviderSchema.optional(), runtimeId: idSchema.optional(), installed: z.boolean().optional(), modelsSource: z.enum(['live', 'fallback', 'cache', 'unknown']).optional(), fullAccessOnly: z.boolean().optional(), notice: z.string().max(500).optional(), id: assistantProviderSchema, name: z.string().max(80), available: z.boolean(), authStatus: z.enum(['ok', 'missing', 'unknown']), models: z.array(assistantModelSchema).max(64), reasoningOptions: z.array(reasoningOptionSchema).max(8), diagnostic: z.string().max(200).optional(), providerKeys: z.array(cliProviderKeyStatusSchema).max(16).optional(), savedSelection: assistantCliSelectionSchema.optional() });
export const addonPackageMaxBytes = 32 * 1024 * 1024;
export const addonZipExtension = /\.zip$/i;
export const addonAttachmentNameSchema = z.string().min(1).max(255).regex(/^[^\u0000-\u001f\u007f/\\]+$/);
export const chatImageMaxBytes = 25 * 1024 * 1024;
export const chatDocumentMaxBytes = 100 * 1024 * 1024;
/** Longest one upload may take. The server's receive limit and the Studio's deadline share it. */
export const uploadRequestMaxMs = 15 * 60_000;
/** Per message. 100 images is the most a provider takes in one request; byte limits bound the rest. */
export const chatMaxImages = 100;
export const chatMaxAttachments = 200;
/** All images of one message together. They travel to the agent as base64 in one JSON reply, so bytes,
 * not the count, are the bound. */
export const chatImagesMaxBytes = 4 * chatImageMaxBytes;
export const chatMaxAttachmentBytes = chatMaxAttachments * chatDocumentMaxBytes;
export const modelBrokerMaxBytes = 8 * 1024 * 1024;
export const chatDocumentExtension = /\.(pdf|csv|tsv|xls|xlsx|docx|pptx|txt|md|markdown|json)$/i;
export function chatUploadKind(required: { name: string; kind?: string }): 'media' | 'document' | 'zip' {
 if (addonZipExtension.test(required.name)) return 'zip';
 return required.kind === 'document' || chatDocumentExtension.test(required.name) ? 'document' : 'media';
}

/** Saved image refs keep their original shape. Documents use the existing Jini file kind. */
export const chatAttachmentSchema = z.strictObject({ path: idSchema,
 name: addonAttachmentNameSchema, kind: z.enum(['image', 'file']),
 size: z.number().int().positive().max(chatDocumentMaxBytes) })
 .refine(ref => ref.size <= (ref.kind === 'image' ? chatImageMaxBytes : addonZipExtension.test(ref.name) ? addonPackageMaxBytes : chatDocumentMaxBytes), 'Invalid attachment kind or size');
export const chatAttachmentsSchema = z.array(chatAttachmentSchema).max(chatMaxAttachments);
/** Owner media browser: what a person needs to see and edit, never storage keys or digests. */
export const mediaStatusSchema = z.enum(['active', 'trashed']);
export const mediaItemSchema = z.strictObject({ id: idSchema, title: z.string().max(2048), alt: z.string().max(4096), caption: z.string().max(16000), credit: z.string().max(4096),
 filename: z.string().max(4096).nullable(), contentType: z.string().max(255).nullable(), width: z.number().int().positive().nullable(), height: z.number().int().positive().nullable(),
 folderId: z.string().max(64).nullable().optional(),
 origin: z.enum(['url', 'picked-folder', 'upload', 'generated']).nullable(), status: mediaStatusSchema, createdAt: z.string().max(64), updatedAt: z.string().max(64) });
export const mediaPageSchema = z.strictObject({ items: z.array(mediaItemSchema).max(100), cursor: idSchema.nullable() });
export const mediaDetailsSchema = z.strictObject({ title: z.string().trim().min(1).max(2048).describe('Title displayed in the Media library.'), alt: z.string().max(4096).describe('Accessibility description of the asset.'), caption: z.string().max(16000).describe('Caption displayed with the item.'), credit: z.string().max(4096).describe('Creative attribution or credit text.') });
export type MediaItem = z.infer<typeof mediaItemSchema>;
export type MediaPage = z.infer<typeof mediaPageSchema>;
export type MediaDetails = z.infer<typeof mediaDetailsSchema>;
const metric = z.enum(['spendMicros', 'spend', 'clicks', 'impressions', 'conversions', 'leads', 'count', 'total', 'revision', 'updatedAt']);
export const chatToolPreviewSchema = z.strictObject({
 columns: z.array(metric).max(metric.options.length).optional(),
 rows: z.array(z.partialRecord(metric, z.union([z.number(), z.string().regex(/^(0|[1-9]\d{0,37})$/)]).nullable())).max(10).optional(),
 truncated: z.boolean().optional(),
 files: z.array(z.strictObject({ name: z.string().min(1).max(160).regex(/^[^/\\\r\n]+$/u),
  url: z.string().regex(/^\/api\/media\/[a-zA-Z0-9_-]{1,256}\/content$/u) })).max(5).optional(),
});
export const chatToolStepSchema = z.discriminatedUnion('kind', [
 z.strictObject({ kind: z.literal('request'), operationId: idSchema, name: idSchema }),
 z.strictObject({ kind: z.literal('result'), operationId: idSchema, status: z.enum(['completed', 'failed', 'unknown']), preview: chatToolPreviewSchema.optional() }),
]);
export type ChatToolStep = z.infer<typeof chatToolStepSchema>;
/** Why a saved reply failed, so reopening the chat says what the live run said. */
// The agent contract imports this module, so the run failure's category and detail bounds are restated here.
export const chatFailureSchema = z.strictObject({ category: z.string().regex(/^[A-Za-z_]{1,40}$/).optional(), detail: z.string().min(1).max(500).optional() });
export type ChatFailure = z.infer<typeof chatFailureSchema>;
export const chatMessageSchema = z.strictObject({ id: idSchema, role: z.enum(["user", "assistant"]), text: z.string().max(65536), attachments: chatAttachmentsSchema.optional(), usage: assistantUsageSchema.optional(), createdAt: epochSchema.optional(), startedAt: epochSchema.optional(), endedAt: epochSchema.optional(),
 toolSteps: z.array(chatToolStepSchema).max(100).optional(), approvalCardIds: z.array(idSchema).max(50).optional(), runId: idSchema.optional(), runStatus: z.enum(['queued', 'running', 'succeeded', 'failed', 'canceled']).optional(), failure: chatFailureSchema.optional() });
export type ChatMessage = z.infer<typeof chatMessageSchema>;


/** Reject excessive nesting before Zod's recursive JSON parser, including cyclic inputs.
 * Pure schema guard; returns false beyond depth 16, without mutating the input.
 * @complexity O(n) values visited, O(16) stack; ingress byte bounds belong to the transport.
 */
function boundedJsonDepth(required: { value: unknown; depth: number; max?: number }): boolean {
 if (required.depth > (required.max ?? 16)) return false;
 if (typeof required.value !== "object" || required.value === null) return true;
 return Object.values(required.value).every(value => boundedJsonDepth({ value, depth: required.depth + 1, max: required.max }));
}

/** JSON wire data: depth <=16 and at most 64 KiB serialized UTF-8, including keys.
 * Zod refinement callbacks use its foreign scalar ABI; no I/O or secret filtering occurs here.
 * @example boundedJsonSchema.safeParse({ query: "campaigns" })
 */
export const boundedJsonSchema = z.unknown()
 .refine(value => boundedJsonDepth({ value, depth: 0 }), "JSON nesting exceeds 16")
 .pipe(z.json())
 .refine(value => new TextEncoder().encode(JSON.stringify(value)).length <= 65536, "JSON exceeds 64 KiB");

/** Count declared components across create/update messages without interpreting vendor wire data.
 * @complexity O(1) time/space per message; component bodies are not traversed here.
 */
function surfaceComponentCount(required: { message: z.infer<typeof boundedJsonSchema> }): number {
 const message = required.message;
 if (typeof message !== "object" || message === null || Array.isArray(message)) return 0;
 return [message.createSurface, message.updateComponents].reduce<number>((total, body) => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return total;
  return total + (Array.isArray(body.components) ? body.components.length : 0);
 }, 0);
}

/** A2UI v1.0 transport envelope. Jini owns message, catalog, props and component-tree validation.
 * Transport bounds: depth 16 and 64 KiB per envelope, 100 declared components in total.
 */
export const a2uiSurfacePayloadSchema = z.strictObject({ type: z.literal("a2ui"), surfaceId: idSchema, invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema, version: z.literal("v1.0"), messages: z.array(boundedJsonSchema).min(1).max(100) })
 .refine(value => value.messages.reduce<number>((total, message) => total + surfaceComponentCount({ message }), 0) <= 100, "Surface exceeds 100 components")
 .refine(value => boundedJsonSchema.safeParse(value).success, "Surface exceeds JSON limits");
export type A2uiSurfacePayload = z.infer<typeof a2uiSurfacePayloadSchema>;

/** A tool's JSON Schema document. No byte or description limit: vendor catalogs ship large schemas.
 * The only bound is nesting depth 64, a stack guard for the recursive parsers and Ajv compile;
 * one pathological schema then drops only its own tool, never the catalog.
 * @example toolSchemaDocumentSchema.safeParse({ type: "object" })
 */
export const toolSchemaDocumentSchema = z.unknown()
 .refine(value => boundedJsonDepth({ value, depth: 0, max: 64 }), "JSON Schema nesting exceeds 64")
 .pipe(z.json());

const cliProviderEnvDenied = { prefixes: ['OM_', 'JINI_', 'NODE_', 'LD_', 'DYLD_', 'OPENCODE_', 'ANTHROPIC_', 'OPENAI_', 'CODEX_', 'CLAUDE_', 'GOOGLE_', 'GEMINI_', 'AWS_', 'SSH_', 'GIT_', 'PYTHON', 'ELECTRON_', 'NPM_', 'SSL_', 'GITHUB_', 'GH_'],
 exact: ['NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'DATABASE_URL'], suffixes: ['_PROXY', '_ROOT_KEY'] } as const;
/** Shared by server and agent: true only for a credential-shaped env name outside the denylist.
 * A second layer behind the name regex, so host, proxy, loader and OM/vendor-account variables can never be forwarded.
 * @example cliProviderEnvAllowed({ name: 'SUBQ_API_KEY' }) // true; OPENAI_API_KEY and NODE_OPTIONS are false
 */
export function cliProviderEnvAllowed(required: { name: string }): boolean {
 const { name } = required;
 const denied = cliProviderEnvDenied;
 return name.length <= 128 && /^[A-Z][A-Z0-9_]*_(API_)?(KEY|TOKEN)$/.test(name) && !denied.exact.some(item => item === name)
  && !denied.prefixes.some(prefix => name.startsWith(prefix)) && !denied.suffixes.some(suffix => name.endsWith(suffix));
}
const cliSavedKeyDenied = ['OM_', 'JINI_', 'NODE_', 'LD_', 'DYLD_'];
/** Names for a value the owner typed into the secure card. Vendor prefixes are allowed here, unlike for inherited
 * variables, because the person chose to give this CLI that value. A provider may also need a setting that is not
 * key-shaped (a region, a host), which Jini's catalog rule admits. Engine, loader and proxy names stay denied.
 * @example cliSavedKeyNameAllowed({ name: 'AWS_REGION' }) // true; PATH, NODE_OPTIONS and DATABASE_URL are false
 */
export function cliSavedKeyNameAllowed(required: { name: string }): boolean {
 const { name } = required;
 const shaped = /^[A-Z][A-Z0-9_]*_(API_)?(KEY|TOKEN)$/.test(name) || isCatalogEnvName({ name });
 return name.length <= 128 && shaped && !name.endsWith('_ROOT_KEY') && name !== 'DATABASE_URL'
  && !cliSavedKeyDenied.some(prefix => name.startsWith(prefix));
}
/** A forwardable credential value, or undefined when unset, blank, over 4096 chars or containing NUL/CR/LF. Never logs or throws the value. */
export function cliProviderEnvValue(required: { value: unknown }): string | undefined {
 const { value } = required;
 return typeof value === 'string' && value.trim() !== '' && value.length <= 4096 && !/[\0\r\n]/.test(value) ? value : undefined;
}
/** Names only per runtime, as the inventory query `opencode:SUBQ_API_KEY,opencode:OTHER_API_KEY`. Values never travel. */
export function cliProviderEnvQuery(required: { providerEnv: Readonly<Record<string, readonly string[]>> }): string {
 return Object.entries(required.providerEnv).flatMap(([runtimeId, names]) => names.map(name => runtimeId + ':' + name)).join(',');
}
/** Strict agent-boundary parse of that query: any malformed, denylisted or oversized entry yields undefined. */
export function parseCliProviderEnvQuery(required: { value: string }): Record<string, string[]> | undefined {
 const entries = required.value ? required.value.split(',') : [];
 if (entries.length > 64) return undefined;
 const parsed = new Map<string, string[]>();
 for (const entry of entries) {
  const [runtimeId, name, extra] = entry.split(':');
  const valid = extra === undefined && idSchema.safeParse(runtimeId).success && cliProviderEnvNameSchema.safeParse(name).success;
  const names = parsed.get(runtimeId) ?? [];
  if (!valid || names.length >= 16) return undefined;
  if (!names.includes(name)) names.push(name);
  parsed.set(runtimeId, names);
 }
 return Object.fromEntries(parsed);
}
/** The one route on which the assistant helper reads saved CLI provider keys, to hand them to the CLI it spawns. */
export const savedCliKeysPath = '/api/agent/v1/cli-provider-keys';
/** The helper's bearer for that route is an HMAC of this label under its per-instance grant key. */
export const savedCliKeysTokenLabel = 'om-cli-provider-keys';
/** Bounds one CLI's provider table, and so one saved-key read. Jini's OpenCode table has about 324 providers. */
export const savedCliKeyNamesMax = 1024;
/** A POST body: a few hundred names do not fit in a request URL. */
export const savedCliKeysQuerySchema = z.strictObject({ agentId: cliProviderIdSchema, names: z.array(cliSavedKeyNameSchema).min(1).max(savedCliKeyNamesMax) });
/** Secret-bearing reply: server to helper only, never to a browser, log or transcript. */
export const savedCliKeysSchema = z.strictObject({ values: z.record(cliSavedKeyNameSchema, z.string().min(1).max(4096)) });
const savableKeyName = z.array(cliSavedKeyNameSchema).max(8);
const savableKeyLabel = z.string().min(1).max(100);
/** One provider of a CLI's table. Its id comes from a public catalog, so it is wider than a plugin's provider id.
 * A provider that needs several values lists them in `fields`; `requiredOneOf` names the alternative sets. */
export const savableCliKeySchema = z.strictObject({ providerId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
 envName: cliSavedKeyNameSchema, label: savableKeyLabel, helpUrl: z.union([z.url().max(512), z.literal('')]), alsoReadFrom: savableKeyName.optional(),
 fields: z.array(z.strictObject({ envName: cliSavedKeyNameSchema, label: savableKeyLabel, secret: z.boolean(), required: z.boolean(), alsoReadFrom: savableKeyName.optional() })).min(1).max(8).optional(),
 requiredOneOf: z.array(savableKeyName.min(1)).max(4).optional() });
export type SavableCliKey = z.infer<typeof savableCliKeySchema>;
/** Agent inventory is facts, not authority: installation, login and model source stay separate. */
export const cliRuntimeSchema = z.strictObject({ discoveryPending: z.boolean().optional(), supportsSubagents: z.boolean().optional(), supportsNativeBrowserExtension: z.boolean().optional(), runtimeId: idSchema, name: z.string().min(1).max(80), installed: z.boolean(),
 authStatus: z.enum(['ok', 'missing', 'unknown']), modelsSource: z.enum(['live', 'fallback', 'cache', 'unknown']),
 models: z.array(assistantModelSchema).max(64), reasoningOptions: z.array(reasoningOptionSchema).max(8),
 supportsNativeToolAccess: z.boolean(), fullAccessOnly: z.boolean(), notice: z.string().max(500).optional(),
 httpBridge: z.boolean(), transport: z.string().max(80).optional(),
 /** Env NAMES the owner selected for this runtime that resolved to no value; never a source or value. */
 missingProviderEnv: z.array(cliProviderEnvNameSchema).max(16).optional(),
 /** Provider keys this CLI can have saved for it, from the runtime's own definition; labels and links only. */
 savableKeys: z.array(savableCliKeySchema).max(savedCliKeyNamesMax).optional() });
export type CliRuntime = z.infer<typeof cliRuntimeSchema>;
/** Only safe argv observed at the actual spawn seam; no environment, stdin, headers or config bytes. */
export const cliLaunchAuditSchema = z.strictObject({ runId: idSchema, runtimeId: idSchema,
 executable: z.string().max(512), argv: z.array(z.string().max(2048)).max(256) });
export type CliLaunchAudit = z.infer<typeof cliLaunchAuditSchema>;
export const cliInventorySchema = z.strictObject({ runtimes: z.array(cliRuntimeSchema).max(64), launches: z.array(cliLaunchAuditSchema).max(32) });
export type CliInventory = z.infer<typeof cliInventorySchema>;
export const cliAllowedToolsSchema = z.array(z.string().min(1).max(256)).max(100);
export const cliDisallowedToolsSchema = z.array(z.string().max(256).regex(/^[A-Za-z][A-Za-z0-9_]*$/)).max(100);
export const cliBrowserGuidanceSchema = z.string().min(1).max(500);
const nativeCliCapabilities = z.strictObject({ shell: z.boolean().describe("Permission to run native shell commands."), fileWrite: z.boolean().describe("Permission for native file writes."), userMcp: z.boolean().describe("Permission to load user-configured MCP tools."),
 subagents: z.boolean().describe("Permission for native subagents."), userSettings: z.boolean().describe("Permission to read user CLI settings."),
 web: z.boolean().describe("Permission for native web tools."), workflows: z.boolean().describe("Permission for native workflows."),
 loginEnvironment: z.boolean().describe("Permission to use the login environment.") });
/** Frozen server-owned launch policy; chat prompts cannot change it. */
export const cliLaunchSchema = z.strictObject({ runtimeId: idSchema, pluginId: idSchema, pluginRevision: idSchema,
 permissionMode: z.enum(['restricted', 'bypass']), nativeToolAccess: z.boolean(), cliParity: z.boolean(),
 nativeImageGeneration: z.literal(true).optional(),
 nativeBrowserExtension: z.boolean().optional(), browserFallbackGuidance: cliBrowserGuidanceSchema.optional(),
 nativeCapabilities: nativeCliCapabilities,
 settingSources: z.array(z.string().max(32)).max(8).optional(), allowedTools: cliAllowedToolsSchema.optional(), disallowedTools: cliDisallowedToolsSchema.optional(),
 modelArgv: z.array(z.string().max(256)).min(1).max(16).optional(), effortArgv: z.array(z.string().max(256)).min(1).max(16).optional(), settings: boundedJsonSchema.pipe(z.record(z.string(), z.json())).optional(),
 providerEnv: z.array(cliProviderEnvNameSchema).max(16).optional() }).refine(consistentCliLaunch, 'Inconsistent native CLI policy');
function consistentCliLaunch({ permissionMode, nativeToolAccess, cliParity, nativeCapabilities, settingSources }: {
 permissionMode: 'restricted' | 'bypass'; nativeToolAccess: boolean; cliParity: boolean;
 nativeCapabilities: z.infer<typeof nativeCliCapabilities>; settingSources?: string[];
}): boolean {
 if (permissionMode === 'bypass') return nativeToolAccess && cliParity;
 const { subagents: _legacy, ...capabilities } = nativeCapabilities;
 return !nativeToolAccess && !cliParity && !settingSources?.length && !Object.values(capabilities).some(Boolean);
}
export type CliLaunch = z.infer<typeof cliLaunchSchema>;
/** Saved assistant selection. Keys are held by the server; this contains only a connection ID.
 * `cliProviderKeys` is names only and an explicit owner opt-in (absent = off): forwarding an ambient secret into a third-party CLI is the documented exception to OM's defaults-on policy. */
export const assistantSettingsSchema = z.strictObject({ mode: z.enum(["sandbox", "model", "cli"]).describe("Assistant execution mode."),
 runtimeId: idSchema.optional().describe("Installed runtime ID for CLI mode."), model: idSchema.describe("Selected model identifier."),
 connectionId: idSchema.nullable().describe("Saved model connection ID, or null for CLI mode."),
 provider: assistantProviderSchema.optional().describe("Provider configured for the selected runtime."),
 effort: idSchema.optional().describe("Supported reasoning effort setting for the selected model."),
 fullCliAccess: z.boolean().optional().describe("Owner preference for full native CLI access."),
 chatBehavior: z.strictObject({
  stopOnClose: z.boolean().optional().describe('Stop the current reply when the chat dock closes. Default off.'),
  alwaysOn: z.boolean().optional().describe('Keep supported CLI chat sessions available between replies. Default on.'),
  compactHistory: z.boolean().optional().describe('Compact finished chat history at server startup. Default on.'),
  multipleAgents: z.boolean().optional().describe('Use subagents when the runtime and owner permissions allow it. Default on.'),
  showContactEmails: z.boolean().optional().describe('Show contact email addresses in the owner audience table. Default off.'),
 }).optional().describe('Chat behavior preferences. Supply only the ones to change.'),
 cliCapabilities: nativeCliCapabilities.partial().optional().describe("Per-capability owner preferences for native CLI tools."),
 nativeBrowserExtensions: boundedJsonSchema.pipe(z.record(idSchema, z.boolean())).optional().describe("Saved native browser extension settings keyed by runtime."),
 cliProviderKeys: boundedJsonSchema.pipe(z.record(idSchema, z.array(cliProviderIdSchema).max(16))).optional().describe("Owner opt-ins listing provider names per runtime. Values are names only.") }).refine(value => value.mode !== 'cli' || Boolean(value.runtimeId && value.provider && value.connectionId === null), "CLI identity required");
export type AssistantSettings = z.infer<typeof assistantSettingsSchema>;

/** The Audience page can display up to 100 leads and 100 contacts. */
const audienceEmailLimit = 200;
export const audienceEmailQuerySchema = z.strictObject({ subjectIds: z.array(idSchema).max(audienceEmailLimit) });
export const audienceEmailRowsSchema = z.array(z.strictObject({ subjectId: idSchema, email: z.string().min(1).max(254) })).max(audienceEmailLimit);
export const audienceEmailsSchema = z.discriminatedUnion('enabled', [
 z.strictObject({ enabled: z.literal(false) }),
 z.strictObject({ enabled: z.literal(true), items: audienceEmailRowsSchema }),
]);
export type AudienceEmails = z.infer<typeof audienceEmailsSchema>;
/** Server-configured model choices; optional for compatibility with existing settings responses. */
export const assistantHelperStatusSchema = z.strictObject({ state: z.enum(['running', 'restarting', 'stopped']) });
export type AssistantHelperStatus = z.infer<typeof assistantHelperStatusSchema>;

export const assistantSettingsStatusSchema = z.strictObject({ settings: assistantSettingsSchema, ready: z.boolean(), status: z.enum(["sandbox", "ready", "reconnect_required", "disconnected", "unavailable"]), models: z.array(assistantModelSchema).max(64).optional(), runtimes: z.array(assistantRuntimeSchema).max(32).optional() });
export type AssistantSettingsStatus = z.infer<typeof assistantSettingsStatusSchema>;
/** Durable media references only; bytes are delivered through the grant-scoped run context. */
export type ChatAttachmentRef = z.infer<typeof chatAttachmentSchema>;
const promptError = 'Prompt must contain text and be at most 65,536 UTF-8 bytes.';
const maxPromptBytes = 65536;
/** Per-chat guidance preferences carried only with a new run. */
export const excludedAgentPluginLimit = 100;
export const excludedAgentPluginIdsSchema = idSchema.array().max(excludedAgentPluginLimit);
/** Studio identifiers are conversational hints. The server never uses them as authority. */
export const studioScreenSchema = z.strictObject({ page: studioNavigationTargetSchema, tab: idSchema.optional(),
 activeTab: idSchema.optional(), assetId: idSchema.optional(), brandRevision: epochSchema.optional(),
 selection: z.strictObject({ kind: z.enum(['lightbox', 'addon', 'dialog', 'row']), id: idSchema.regex(/^[A-Za-z0-9][A-Za-z0-9_.:@-]*$/) }).optional() });
export type StudioScreen = z.infer<typeof studioScreenSchema>;
/** The person's chat setting for this turn; the agent turns it into model instructions. */
export const replyLengthSchema = z.enum(['short', 'normal', 'detailed']);
/** The drawn-screen engine the person turned on for this turn. Its instructions join the model's system prompt. */
export const screenEngineRunSchema = z.strictObject({ id: idSchema, version: idSchema,
 instructions: z.string().min(1).refine(value => new TextEncoder().encode(value).length <= 65536) });
export const conversationNavigationSchema = z.strictObject({ kind: z.literal('open-conversation'), conversationId: idSchema.describe('Saved conversation ID from the chat list.') });
export const chatDisplayActionHandle = 'chat-display-set';
export const chatDisplaySchema = z.strictObject({ tools: z.enum(['show', 'collapsed', 'hidden']), done: z.boolean(), thinking: z.boolean() });
export const chatWatchPreferenceHandle = 'chat-watch-preference';
export const watchPreferenceSchema = z.enum(['auto', 'watch', 'background']);
/** Read the current Jini attachment token at send time; it is never stored in chat history. */
export const assistantRunRequestSchema = z.strictObject({ prompt: z.string({ error: promptError }).max(maxPromptBytes, promptError)
 .pipe(z.string().refine(value => value.trim().length > 0 && new TextEncoder().encode(value).length <= maxPromptBytes, promptError)),
 attachments: chatAttachmentsSchema.optional(), excludedAgentPluginIds: excludedAgentPluginIdsSchema.optional(), conversationId: idSchema.optional(), frontendSessionId: idSchema.optional(), frontendBindToken: z.string().min(1).max(8192).optional(), watch: z.boolean().optional(), screen: studioScreenSchema.optional(), replyLength: replyLengthSchema.optional(), screenEngine: screenEngineRunSchema.optional(),
 /** What the person typed, when `prompt` also carries composer hints. This is what the chat saves and shows. */
 typed: z.string().max(maxPromptBytes).optional() });
export type AssistantRunRequest = z.infer<typeof assistantRunRequestSchema>;

/** Owner-scoped history DTOs; scope is bound by the authenticated server, never supplied here. */
export const conversationDispositionSchema = z.enum(['archived', 'trashed']);
export type ConversationDisposition = z.infer<typeof conversationDispositionSchema>;
export const conversationMoveSchema = z.strictObject({ conversationId: idSchema.describe('ID of the saved chat to move.'), move: z.enum(['archive', 'restore_archive', 'restore_trash']).describe('Archive the chat or restore it from its current disposition.') });
export type ConversationMove = z.infer<typeof conversationMoveSchema>;
/** What a chat split from another one starts with. */
export const conversationSeedSchema = z.strictObject({ title: z.string().trim().min(1).max(200).describe('Title of the new chat.'),
 summary: z.string().min(1).max(60_000).describe('Earlier excerpts the new chat starts with.') });
export const conversationSummarySchema = z.strictObject({ conversationId: idSchema, title: z.string().max(200), createdAt: epochSchema, updatedAt: epochSchema, messageCount: z.number().int().nonnegative().optional() });
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;
// Jini SQL chat cursors encode the owner scope and page anchor as an opaque token.
export const conversationCursorSchema = z.string().min(1).max(8192);
export const conversationListSchema = z.strictObject({ items: z.array(conversationSummarySchema).max(100), cursor: conversationCursorSchema.nullable() });
export type ConversationList = z.infer<typeof conversationListSchema>;
// All settled model and CLI turns in the conversation, independent of the message page.
const usageTotalsSchema = assistantUsageSchema.omit({ kind: true }).extend({ runs: z.number().int().nonnegative() });
export const conversationSchema = z.strictObject({ conversation: conversationSummarySchema, usageTotals: usageTotalsSchema.optional(), messages: z.array(chatMessageSchema).max(100), surfaces: z.array(a2uiSurfacePayloadSchema).max(100).optional(),
  omittedChartRunIds: z.array(idSchema).max(100).optional().describe('Runs whose saved charts did not fit in this response.'), cursor: conversationCursorSchema.nullable() });
export type Conversation = z.infer<typeof conversationSchema>;
export const conversationReadSchema = z.strictObject({ conversationId: idSchema, limit: z.number().int().min(1).max(100), cursor: conversationCursorSchema.optional() });
/** Internal native continuation receipt. Only the scoped agent context can read it back. */
export const cliSessionRefSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/);
/** Not strict: receipts saved by older versions carry fields that are dropped here. */
export const cliSessionSchema = z.object({ sessionRef: cliSessionRefSchema, sessionKey: digestSchema, systemDigest: digestSchema, screenDigest: digestSchema });
export type CliSession = z.infer<typeof cliSessionSchema>;
const workspaceTimeSchema = z.strictObject({
 nowIso: z.iso.datetime(), nowEpochMs: epochSchema, timeZone: z.string().min(1).max(64),
 localDate: z.iso.date(), localWeekday: z.enum(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']),
});

/** Saved history sent with a turn. The server sends `assistantHistoryBytes` unless its host sets
 * another budget, up to the context ceiling; images are bounded by their own limits. */
export const assistantHistoryMessages = 500;
export const assistantHistoryBytes = 512 * 1024;
export const assistantContextMaxBytes = 4 * 1024 * 1024;
export const assistantContextSchema = z.strictObject({ settings: assistantSettingsSchema, cliLaunch: cliLaunchSchema.optional(), protocol: modelProtocolSchema.optional(), messages: z.array(chatMessageSchema).max(assistantHistoryMessages),
 /** Older saved messages were left out of `messages` to fit the limits. */
 earlierOmitted: z.literal(true).optional(),
 locale: localeSchema.optional(), workspaceTime: workspaceTimeSchema.optional(), attachments: chatAttachmentsSchema.optional(), cliSession: cliSessionSchema.optional(),
 images: z.array(z.strictObject({ mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  data: z.string().min(4).max(4 * Math.ceil(chatImageMaxBytes / 3)).regex(/^[A-Za-z0-9+/]+={0,2}$/).refine(value => value.length % 4 === 0) })).max(chatMaxImages).optional() })
 .refine(value => new TextEncoder().encode(JSON.stringify({ ...value, images: undefined, cliSession: undefined })).length <= assistantContextMaxBytes, "Context exceeds 4 MiB");
export type AssistantContext = z.infer<typeof assistantContextSchema>;

/** Discovery data only; effects are classified and authority is rechecked by the server. */
export const toolDescriptorSchema = z.strictObject({ name: idSchema, description: z.string(), inputSchema: toolSchemaDocumentSchema.pipe(z.record(z.string(), z.json())), effects: z.array(effectCategorySchema).min(1).max(10) });
export type ToolDescriptor = z.infer<typeof toolDescriptorSchema>;
/** Offset into the filtered tool list. The catalog outgrows one page once add-on and plugin tools join it. */
const toolCursorSchema = z.string().regex(/^\d{1,6}$/);
const toolSearchWireSchema = z.strictObject({ query: z.string().max(1024).optional(), limit: z.number().int().min(1).max(100).default(25), cursor: toolCursorSchema.optional() });
export type ToolSearch = z.infer<typeof toolSearchWireSchema>;
/** Preserve Zod pipe compatibility for callers that already supply a numeric limit. Boundary parsing accepts omission. */
export const toolSearchSchema = toolSearchWireSchema as typeof toolSearchWireSchema & z.ZodType<ToolSearch, ToolSearch>;
/** One page of tool descriptors; a null cursor means the list is complete. */
export const toolPageSchema = z.strictObject({ items: toolDescriptorSchema.array().max(100), cursor: toolCursorSchema.nullable() });
export type ToolPage = z.infer<typeof toolPageSchema>;
export const toolCallSchema = z.strictObject({ name: idSchema, input: boundedJsonSchema, operationId: idSchema });
export type ToolCall = z.infer<typeof toolCallSchema>;
export const fileToolOutputMaxBytes = 224 * 1024;
export const toolResultOutputSchema = z.unknown()
 .refine(value => boundedJsonDepth({ value, depth: 0 }), "JSON nesting exceeds 16")
 .pipe(z.json())
 .refine(value => new TextEncoder().encode(JSON.stringify(value)).length <= fileToolOutputMaxBytes, "Tool output exceeds its byte limit");

/** A tool output that is a picture. The agent shows the model the image itself and saves only the text in the conversation. */
export const toolImageOutputSchema = z.strictObject({ image: z.strictObject({ mimeType: z.enum(['image/jpeg', 'image/png']), data: z.base64().min(1) }), text: z.string() });
export type ToolImageOutput = z.infer<typeof toolImageOutputSchema>;

/** Pending means no tool output yet. A completed result carries the actual bounded output. */
export const toolResultSchema = z.discriminatedUnion("status", [
 z.strictObject({ status: z.literal("completed"), output: toolResultOutputSchema }),
 z.strictObject({ status: z.literal("pending"), operationId: idSchema, cardId: idSchema.optional() }),
]);
export type ToolResult = z.infer<typeof toolResultSchema>;
/** Interrupted approval waits require fresh authority; unknown outcomes are never retried blindly. */
export const toolOperationSchema = z.discriminatedUnion("status", [
 z.strictObject({ status: z.literal("pending"), operationId: idSchema, cardId: idSchema.optional() }),
 z.strictObject({ status: z.literal("completed"), operationId: idSchema, output: toolResultOutputSchema }),
 z.strictObject({ status: z.literal("cancelled"), operationId: idSchema }),
 z.strictObject({ status: z.literal("interrupted"), operationId: idSchema }),
 z.strictObject({ status: z.literal("failed"), operationId: idSchema, error: appErrorSchema }),
 z.strictObject({ status: z.literal("unknown"), operationId: idSchema, error: appErrorSchema }),
]);
export type ToolOperation = z.infer<typeof toolOperationSchema>;
export * from './budget-alerts.js';
