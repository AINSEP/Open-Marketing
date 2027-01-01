/** Pure add-on wire contracts. Hosts, credential resolution and dispatch live on the server. */
import { z } from "zod";
import { addonAttachmentNameSchema, addonPackageMaxBytes, boundedJsonSchema, cliAllowedToolsSchema, cliBrowserGuidanceSchema, cliDisallowedToolsSchema, cliProviderEnvNameSchema, cliProviderIdSchema, modelProtocolSchema, modelPrice, toolDescriptorSchema } from "../api/index.js";
import { effectCategorySchema } from "../capabilities/index.js";
import type { DailyLimitRequirement, MoneyExposure, PluginCapabilityDependencies } from "../capabilities/index.js";
import { digestSchema, epochSchema, idSchema, pageQuerySchema, parseBoundary } from "../values/index.js";
import type { CallContext, CallOptions, Outcome } from "../values/index.js";

export const addonKindSchema = z.enum(["plugin", "agent-plugin", "skill"]);
export type AddonKind = z.infer<typeof addonKindSchema>;
/** Activation is operator-owned. Installation alone never implies enabled. */
export const addonSummarySchema = z.strictObject({ id: idSchema, kind: addonKindSchema, name: z.string().min(1).max(200), description: z.string().max(4096), version: idSchema, enabled: z.boolean(), revision: idSchema, builtIn: z.boolean().optional(), admitted: z.boolean().optional(), catalogFailed: z.literal(true).optional(), catalogFailure: z.enum(['package', 'tools', 'connection']).optional(), hasCredentialCards: z.boolean().optional(), accountKinds: z.enum(['ad', 'social']).array().max(2).optional(), provides: z.string().min(1).max(128).array().max(8).optional(), skills: z.string().min(1).max(200).array().max(100).optional(), skillDescriptions: z.record(z.string(), z.string().max(4096)).optional() });
export type AddonSummary = z.infer<typeof addonSummarySchema>;
export const addonListRequestSchema = pageQuerySchema.extend({ kind: addonKindSchema.optional().describe('Filter to one add-on package kind.') });
export type AddonListRequest = z.infer<typeof addonListRequestSchema>;
export const addonListSchema = z.strictObject({ items: z.array(addonSummarySchema).max(100), cursor: idSchema.nullable() });
export type AddonList = z.infer<typeof addonListSchema>;
export const setAddonEnabledSchema = z.strictObject({ kind: addonKindSchema.describe("Package kind from the add-on list."), id: idSchema.describe("Installed add-on ID."), enabled: z.boolean().describe("True activates the add-on. False disables it.") });
export type SetAddonEnabled = z.infer<typeof setAddonEnabledSchema>;
export const uninstallAddonSchema = z.strictObject({ kind: addonKindSchema.describe("Package kind of the installed add-on."), id: idSchema.describe("ID of the installed package to remove.") });
export type UninstallAddon = z.infer<typeof uninstallAddonSchema>;
export const addonUninstallReceiptSchema = z.strictObject({ kind: addonKindSchema, id: idSchema, removed: z.literal(true) });
export type AddonUninstallReceipt = z.infer<typeof addonUninstallReceiptSchema>;

export const addonFolderJsonMaxBytes = 48 * 1024 * 1024;

const relativePathSchema = z.string().min(1).max(1024).regex(/^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^\\:\x00-\x1f]+$/)
 .refine(path => !path.startsWith("/") && !path.endsWith("/") && !path.includes("//"));
const uploadBytes = z.string().max(44739244).regex(/^[A-Za-z0-9+/]*={0,2}$/)
 .refine(base64 => base64.length % 4 === 0);

/** Base64 is validated before this pure byte count. No decoding or filesystem access occurs.
 * @complexity O(1) time and space for a single validated base64 string.
 */
function decodedBytes(required: { base64: string }): number {
 const padding = required.base64.endsWith("==") ? 2 : Number(required.base64.endsWith("="));
 return required.base64.length / 4 * 3 - padding;
}

/** One upload flow: ZIP bytes or relative folder files. Aggregate decoded cap is 32 MiB.
 * The HTTP host must also enforce the 48 MiB JSON ingress cap and Jini's stricter format caps.
 * @example addonUploadSchema.safeParse({ kind: "files", files: [{ path: "SKILL.md", base64: "YQ==" }] })
 */
export const addonUploadSchema = z.discriminatedUnion("kind", [
 z.strictObject({ kind: z.literal("zip").describe("Provide a ZIP package as bytes."), base64: uploadBytes.min(1).describe("Base64-encoded bytes of the ZIP package.") }),
 z.strictObject({ kind: z.literal("files").describe("Provide the files of a package folder."), files: z.array(z.strictObject({ path: relativePathSchema.describe("Path relative to the package folder."), base64: uploadBytes.describe("Base64-encoded contents of this file.") })).min(1).max(4096).describe("Files making up the package folder.") }),
]).refine(upload => {
 if (upload.kind === "zip") return decodedBytes({ base64: upload.base64 }) <= addonPackageMaxBytes;
 return upload.files.reduce((total, file) => total + decodedBytes({ base64: file.base64 }), 0) <= addonPackageMaxBytes;
}, "Upload exceeds 32 MiB decoded");
export type AddonUpload = z.infer<typeof addonUploadSchema>;
export const installAddonSchema = z.strictObject({ kind: addonKindSchema.optional().describe("Package kind if supplied explicitly."), upload: addonUploadSchema });
export type InstallAddon = z.infer<typeof installAddonSchema>;
export const addonAttachmentRefSchema = z.strictObject({ id: idSchema.describe("Package attachment ID from the current turn."), name: addonAttachmentNameSchema.describe("Exact attached filename.") });
export const installAddonToolSchema = installAddonSchema.extend({ upload: z.union([
 addonUploadSchema, z.strictObject({ kind: z.literal('attachmentRef').describe('Use the ZIP attached to the current turn.'), ref: addonAttachmentRefSchema.describe('Exact attachment reference.') }),
]).describe('Package supplied as ZIP bytes, folder files or a turn attachment.') });

/** Preserve known effects, including ad_spend, and map unknown/missing/empty effects to write.
 * Zod union order matters: a mixed [ad_spend, future_effect] must retain financial authority.
 */
export const addonToolEffectsSchema = z.array(z.union([effectCategorySchema, z.string().min(1).max(100).transform(() => "write" as const)]))
 .max(10).nullish().transform(effects => effects?.length ? effects : ["write" as const]);
/** Secret-free discovery metadata; revision and activation are rechecked at invocation.
 * @example addonToolSourceSchema.safeParse({ id: "s", kind: "plugin", addonId: "p", name: "report", description: "Read a report", inputSchema: {}, revision: "r1", effects: ["read"] })
 */
export const addonToolSourceSchema = z.strictObject({ id: idSchema, kind: addonKindSchema, addonId: idSchema, name: idSchema, description: z.string().max(4096), inputSchema: boundedJsonSchema.pipe(z.record(z.string(), z.json())), revision: idSchema, effects: addonToolEffectsSchema });
export type AddonToolSource = z.infer<typeof addonToolSourceSchema>;

/** Plugin discovery metadata. A tool can require fresh owner approval; connection-only tools are read-only. */
export const pluginToolSchema = toolDescriptorSchema.extend({
 description: z.string().min(1).max(4096), connectionOnly: z.literal(true).optional(), ownerOnly: z.literal(true).optional(),
 unavailableReason: z.string().max(200).optional(), capabilityId: idSchema.optional(),
}).refine(tool => !tool.connectionOnly || (tool.effects.length === 1 && tool.effects[0] === "read"));
export type PluginTool = z.infer<typeof pluginToolSchema>;
/** Per-call host identity and effect evidence; the declaration itself grants no authority. */
export type PluginToolInvocation = {
 context: CallContext; connection: { connectionId: string; accountId: string | null };
 name: string; operationId: string; input: unknown; moneyExposure: MoneyExposure | null; requiredLimit: DailyLimitRequirement | null;
};
/** Inert plugin factory; host effects and credentials remain scoped to one invocation. */
export type PluginToolsFactory = (required: PluginCapabilityDependencies) => {
 invoke(required: PluginToolInvocation, optional?: CallOptions): Promise<Outcome<unknown>>;
};

/** Produce JSON Schema discovery and a parser from the same Zod declarations, without effects.
 * Invalid declarations (including duplicate names or unrepresentable schemas) throw at definition.
 * parseTool returns fixed invalid_input errors for unknown names and invalid input.
 * @param required Zod tool declarations, including OM effect floors and optional discovery metadata.
 * @returns Validated descriptors and a parser that retains each original Zod schema.
 * @example definePluginTools({ tools: [{ name: "report", description: "Read reports", effects: ["read"], inputSchema: z.strictObject({}) }] })
 * @complexity Definition O(n + s) time/space for n tools and total schema size s; parsing is schema-dependent with O(1) name lookup.
 */
export function definePluginTools(required: {
 tools: readonly (Omit<PluginTool, "inputSchema"> & { inputSchema: z.ZodType })[];
}): { tools: PluginTool[]; parseTool(required: { name: string; input: unknown }): Outcome<unknown> } {
 const tools = required.tools.map(tool => pluginToolSchema.parse({ ...tool, inputSchema: z.toJSONSchema(tool.inputSchema, { io: "input" }) }));
 if (new Set(tools.map(tool => tool.name)).size !== tools.length) throw new Error("Duplicate plugin tool name");
 const schemas = new Map(required.tools.map(tool => [tool.name, tool.inputSchema]));
 return { tools, parseTool(required: { name: string; input: unknown }): Outcome<unknown> {
  const schema = schemas.get(required.name);
  if (!schema) return { ok: false, error: { code: "invalid_input", message: "Unknown plugin tool", retryable: false } };
  return parseBoundary({ schema, input: required.input });
 } };
}

/** Public connection status is saved/reconnect_required/disconnected; no verification probe exists. */
export const integrationSummarySchema = z.strictObject({ connectionId: idSchema, pluginId: idSchema, status: z.enum(["saved", "reconnect_required", "disconnected"]) });
export type IntegrationSummary = z.infer<typeof integrationSummarySchema>;
export const integrationListSchema = z.strictObject({ items: z.array(integrationSummarySchema).max(100), cursor: idSchema.nullable() });
export type IntegrationList = z.infer<typeof integrationListSchema>;
/** Owner HTTP or CLI stdin only. Never use this schema as a chat tool's input. */
export const connectIntegrationTokenSchema = z.strictObject({ connectionId: idSchema, pluginId: idSchema, plaintext: z.string().min(1).max(65536), replace: z.boolean().optional() });
export type ConnectIntegrationToken = z.infer<typeof connectIntegrationTokenSchema>;
export const disconnectIntegrationSchema = z.strictObject({ connectionId: idSchema.describe("Saved connection ID from the integrations list.") });
export type DisconnectIntegration = z.infer<typeof disconnectIntegrationSchema>;

const text = z.string().trim().min(1).max(512);
const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
function urlWithProtocol({ allowed }: { allowed(input: { url: URL }): boolean }) {
 return z.url().max(2048).refine(value => {
 if (!URL.canParse(value)) return false;
 const url = new URL(value);
 // URLSearchParams decodes names before credential aliases are checked.
 const secretQuery = [...url.searchParams.keys()].some(key => /^(key|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|auth[_-]?token|authorization|auth|password|secret|token)$/i.test(key));
 return allowed({ url }) && !url.username && !url.password && !url.hash && !secretQuery;
 });
}
const httpsUrl = urlWithProtocol({ allowed: ({ url }) => url.protocol === 'https:' });
const loopback = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;
const credentialOrigin = urlWithProtocol({ allowed: ({ url }) => url.protocol === 'https:' || (url.protocol === 'http:' && loopback.test(url.hostname)) })
 .refine(value => URL.canParse(value) && new URL(value).origin === value);
const privateLan = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)\d+(?:\.\d+){1,2}$/;
const modelOrigin = urlWithProtocol({ allowed: ({ url }) => url.protocol === 'https:' || (url.protocol === 'http:' &&
 (loopback.test(url.hostname) || privateLan.test(url.hostname) || /^\[f[cd][0-9a-f]{2}:/i.test(url.hostname))) })
 .refine(value => URL.canParse(value) && new URL(value).origin === value);
const assetPath = z.string().max(240).regex(/^io\.github\.ainsep\.openmarketing\/assets\/[A-Za-z0-9_-]+\.(svg|png|html|json)$/);
/** An optional whole-value pattern, for an address or a key whose SDK would otherwise print a mistyped one. */
const fieldPattern = z.string().min(3).max(512).refine(value => {
 try { return value.startsWith('^') && value.endsWith('$') && Boolean(new RegExp(value)); } catch { /* Invalid patterns cannot serve as add-on validators. */ return false; }
}, 'Invalid field pattern');
const choice = z.string().max(64);
/** Jini's provider-setting shapes, so a card can carry a provider's own conditional requirements. */
const requiredWhen = z.object({ field: name, in: z.array(choice).min(1).max(16) });
const requiredUnless = z.object({ field: name, equals: choice, orPresent: name.optional(), headerNames: z.array(choice).max(8).optional() });
const field = z.object({ name, label: text, hint: text.optional(), required: z.boolean().optional(), type: z.enum(['string', 'integer']).default('string'),
 options: z.array(z.object({ value: choice.min(1), label: text })).min(1).max(16).optional(), default: choice.optional(),
 pattern: fieldPattern.optional(), requiredWhen: requiredWhen.optional(), requiredUnless: requiredUnless.optional() });
const secretField = field.omit({ type: true, options: true, default: true });
const requestPath = z.array(name).min(1).max(4);
const tokenBudget = z.number().int().positive().max(1_000_000);
/** Data-only provider declaration. Request fragments are bounded JSON objects, not execution authority.
 * Absent pricing means unknown cost; observedOn records the price source's verification date.
 */
export const modelProviderSchema = z.object({
 protocol: modelProtocolSchema, endpoint: modelOrigin, label: text,
 reasoning: z.object({
  effortPath: requestPath.optional(),
  budget: z.object({
   path: requestPath,
   tokens: z.object({ low: tokenBudget, medium: tokenBudget, high: tokenBudget }),
  }).optional(),
 }).optional(),
 models: z.array(z.object({
  id: idSchema, label: text,
  efforts: z.array(z.object({ id: idSchema, label: text, request: boundedJsonSchema.pipe(z.record(z.string(), z.json())) })).max(8),
  pricing: z.object({
   inputUsdPerMTok: modelPrice, outputUsdPerMTok: modelPrice,
   cachedInputUsdPerMTok: modelPrice.optional(), cacheWriteUsdPerMTok: z.record(idSchema, modelPrice).optional(),
   source: httpsUrl, observedOn: z.iso.date(),
  }).optional(),
 })).max(64).default([]),
});
export type ModelProvider = z.infer<typeof modelProviderSchema>;

/** Declarative mail discovery; contained module paths grant no execution authority.
 * @example mailAdapterDescriptorSchema.safeParse({ id: 'example-mail', label: 'Example mail', module: 'mail/index.mjs', credentialKeys: ['token'], feedback: true })
 */
export const mailAdapterDescriptorSchema = z.object({
 id: idSchema, label: text, module: relativePathSchema.regex(/\.mjs$/),
 credentialKeys: z.array(name).min(1).max(8), feedback: z.boolean(),
});
/** Parse mail declarations alongside other extension fields; sibling keys are accepted and stripped.
 * @example mailManifestExtensionSchema.safeParse({ enabled: false, mailAdapters: [] })
 */
export const mailManifestExtensionSchema = z.object({ mailAdapters: z.array(mailAdapterDescriptorSchema).max(16).optional() });

/** Owner mail selection and readiness; null explicitly clears a selection. */
export const mailProviderSelectionSchema = z.strictObject({
 selected: idSchema.nullable().describe("Connected mail plugin ID, or null to clear the selection."),
 /** Owner-set From address, syntax-checked only (not verified).
  * Null clears to the manifest alertFrom default; omitted = unchanged. */
 alertFrom: z.email().max(254).nullable().optional().describe("Optional From address override. Null clears it and omission keeps it unchanged."),
});
export const mailProviderSettingsSchema = mailProviderSelectionSchema.extend({ candidates: z.array(z.strictObject({
    pluginId: idSchema, label: z.string().min(1).max(200), status: z.enum(['connected', 'not_connected']),
})).max(1000) });
export type MailProviderSelection = z.infer<typeof mailProviderSelectionSchema>;
export type MailProviderSettings = z.infer<typeof mailProviderSettingsSchema>;
/** Closed set of save kinds the host accepts. Every layer that switches on a card kind uses this
 * union, so a registry kind is either mapped at the host overlay or rejected, never half-handled.
 */
export const credentialSaveKindSchema = z.enum(['oauth', 'oauth-client', 'api-key', 'app-credentials', 'plugin-secret']);
export type CredentialSaveKind = z.infer<typeof credentialSaveKindSchema>;
/** Declarative credential forms; declarations confer no authority or storage access.
 * Zod callbacks retain its foreign value/context ABI, matching the server's card validation.
 */
export const cardSchema = z.object({
 target: idSchema, title: text, label: text, category: text, intro: text,
 usedFor: z.array(z.string().min(1).max(120)).max(8), keyHint: text.optional(),
 helpUrl: httpsUrl, helpLabel: text, baseUrl: credentialOrigin, probeUrl: httpsUrl.optional(),
 additionalHosts: z.array(credentialOrigin).max(8).optional(), fields: z.array(field).max(16).optional(),
 secretFields: z.array(secretField).max(16).optional(),
 tokenPattern: z.string().min(3).max(512).refine(value => {
  try { return value.startsWith("^") && value.endsWith("$") && Boolean(new RegExp(value)); } catch { /* Invalid patterns cannot serve as add-on validators. */ return false; }
 }, "Invalid token pattern").optional(),
 saveKind: credentialSaveKindSchema,
 saveTarget: idSchema.optional(), permissions: z.array(z.string().min(1).max(120)).max(16).optional(), icon: assetPath.optional(),
}).superRefine((card, ctx) => {
 if (card.tokenPattern && card.saveKind !== 'api-key') ctx.addIssue({ code: 'custom', message: 'Token pattern requires api-key' });
 const fields = [...(card.fields ?? []), ...(card.secretFields ?? [])];
 if (fields.length > 16 || new Set(fields.map(entry => entry.name)).size !== fields.length) ctx.addIssue({ code: 'custom', message: 'Invalid fields' });
 if (card.probeUrl && URL.canParse(card.probeUrl) && new URL(card.probeUrl).origin !== card.baseUrl) ctx.addIssue({ code: 'custom', message: 'Invalid probe origin' });
 if (card.saveKind === 'api-key' && (fields.length !== 1 || fields[0].name !== 'token' || !card.secretFields?.[0]?.required)) ctx.addIssue({ code: 'custom', message: 'Token requires a password field' });
});
/** Host-bound public card metadata; icon digests verify corruption only. */
export const credentialCardSchema = cardSchema.safeExtend({ pluginId: idSchema, actionSupported: z.boolean(), iconDigest: digestSchema.optional() });
export type CredentialCard = z.infer<typeof credentialCardSchema>;
/** An optional official portal or setup guide. Credential names and labels stay on the cards. */
export const credentialSetupUrlSchema = httpsUrl;
/** Secret-free integration status and host-bound cards. */
export const credentialPluginStatusSchema = z.strictObject({
 configured: z.boolean(), clientId: z.string().min(1).max(2048).optional(), guidance: text.optional(),
 preflight: z.discriminatedUnion('status', [z.strictObject({ status: z.literal('ready_to_sign_in'), callbackUrl: z.url().max(2048) }), z.strictObject({ status: z.literal('not_configured'), reason: z.enum(['provider_unavailable', 'callback_unavailable', 'client_required']), callbackUrl: z.url().max(2048).optional() })]).optional(),
 credentialCards: z.array(credentialCardSchema).max(32), credentialSetupUrl: credentialSetupUrlSchema.optional(),
 connections: z.array(integrationSummarySchema).max(100),
 connectionsCursor: idSchema.nullable(),
});

/** Owner ingress only: the host binds secret access to the executing plugin, never tool input. */
export const pluginSecretQuerySchema = z.strictObject({ pluginId: idSchema.describe("Installed plugin ID to check for saved secret settings.") });
/** Named declared fields; null removes the plugin's sealed record. */
export const pluginSecretSetSchema = pluginSecretQuerySchema.extend({ values: z.record(name, z.string().min(1).max(8192)).nullable() });
export const pluginSecretSaveSchema = pluginSecretSetSchema.extend({ values: pluginSecretSetSchema.shape.values.unwrap() });
export type PluginSecretSave = z.infer<typeof pluginSecretSaveSchema>;
export type PluginSecretSet = z.infer<typeof pluginSecretSetSchema>;
/** Status never includes secret values. */
export const pluginSecretStatusSchema = z.strictObject({ configured: z.boolean() });
export type PluginSecretStatus = z.infer<typeof pluginSecretStatusSchema>;

/** Plugin-declared, non-secret conversion settings; declarations grant no authority. */
export const conversionSettingsDeclarationSchema = z.strictObject({ fields: z.array(z.strictObject({ name, label: text, hint: text.optional(), kind: z.enum(['string', 'string-map']), format: z.enum(['decimal-id', 'code', 'text']), optional: z.literal(true).optional() })).min(1).max(8)
 .refine(fields => new Set(fields.map(field => field.name)).size === fields.length) });
export type ConversionSettingsDeclaration = z.infer<typeof conversionSettingsDeclarationSchema>;
export const conversionSettingsValuesSchema = z.record(name, z.union([z.string().min(1).max(128), z.record(idSchema, z.string().min(1).max(128))]));
export type ConversionSettingsValues = z.infer<typeof conversionSettingsValuesSchema>;
export const setConversionSettingsSchema = z.strictObject({ pluginId: idSchema.describe("Installed plugin ID owning the conversion settings."), values: conversionSettingsValuesSchema.describe("Non-secret values matching the plugin’s declared conversion fields.") });
export const conversionSettingsStatusSchema = z.strictObject({ pluginId: idSchema, declaration: conversionSettingsDeclarationSchema.nullable(), values: conversionSettingsValuesSchema.nullable() });
export type ConversionSettingsStatus = z.infer<typeof conversionSettingsStatusSchema>;

/** Secret-free OAuth wire replies; hosts may apply stricter browser display checks. */
export const oauthClientStatusSchema = z.union([z.strictObject({ configured: z.literal(false), guidance: z.string().max(512).optional() }), z.strictObject({ configured: z.literal(true), clientId: z.string().min(1).max(2048), guidance: z.string().max(512).optional() })]);
export const oauthStatusSchema = z.union([z.strictObject({ status: z.enum(['pending', 'complete', 'expired']), connection: integrationSummarySchema.optional() }), oauthClientStatusSchema]);
export const oauthChallengeSchema = z.strictObject({ transactionId: idSchema, authorizationUrl: z.url().max(4096), expiresAt: epochSchema });
/** Asset addresses expose only the server's digest route; digest checks corruption, not admission. */
const chartAssetUrlSchema = z.string().max(2048).regex(/^\/api\/addons\/v1\/chart-assets\/[a-f0-9]{64}\/[A-Za-z0-9_.-]+$/);
export const chartProviderDescriptorSchema = z.strictObject({ id: idSchema, pluginId: idSchema, version: idSchema, digest: digestSchema, contractVersion: z.literal(1), kinds: z.array(idSchema).min(1).max(100), javascript: chartAssetUrlSchema, stylesheet: chartAssetUrlSchema.optional() });
export type ChartProviderDescriptor = z.infer<typeof chartProviderDescriptorSchema>;
export const chartProviderListSchema = z.strictObject({ providers: z.array(chartProviderDescriptorSchema).max(100) });
export type ChartProviderList = z.infer<typeof chartProviderListSchema>;
export const chartProviderCursorSchema = z.strictObject({ revision: digestSchema.describe("Provider inventory revision from the previous page."), offset: z.number().int().min(1).max(99).describe("Continuation offset from the previous page.") });
export const chartProviderPageSchema = chartProviderListSchema.extend({ revision: digestSchema, nextCursor: chartProviderCursorSchema.nullable() });

/** Agent Plugins declare CLI membership and data-only launch settings; Jini owns native flags. */
export const cliDeclarationSchema = z.object({ runtimeId: idSchema.max(128), label: z.string().min(1).max(80).optional(), fullAccessOnly: z.boolean().optional(), notice: z.string().max(500).optional(), execution: z.enum(['enabled', 'deferred']),
 nativeImageGeneration: z.literal(true).optional(),
 nativeBrowserLabel: z.string().min(1).max(80).optional(), browserFallbackGuidance: cliBrowserGuidanceSchema.optional(),
 allowedTools: cliAllowedToolsSchema.optional(), disallowedTools: cliDisallowedToolsSchema.optional(),
 modelArgv: z.array(z.string().min(1).max(256)).min(1).max(16).optional(), effortArgv: z.array(z.string().min(1).max(256)).min(1).max(16).optional(),
 reason: z.string().max(200).optional(), settings: boundedJsonSchema.pipe(z.record(z.string(), z.json())).optional(),
 /** Env-keyed model providers this CLI lists only when the named variable is in its process env. Names only; the owner opts in per runtime. */
 providerKeys: z.array(z.object({ provider: cliProviderIdSchema, env: cliProviderEnvNameSchema })).max(16).optional() }).superRefine((value, ctx) => {
 if (value.execution === 'enabled' && !value.modelArgv) ctx.addIssue({ code: 'custom', path: ['modelArgv'], message: 'An enabled CLI runtime must declare modelArgv.' });
 for (const key of ['provider', 'env'] as const) {
  const names = (value.providerKeys ?? []).map(item => item[key]);
  if (new Set(names).size !== names.length) ctx.addIssue({ code: 'custom', path: ['providerKeys'], message: 'providerKeys ' + key + ' values must be unique.' });
 }
 for (const [key, placeholder] of [['modelArgv', '{model}'], ['effortArgv', '{effort}']] as const) {
  const argv = value[key];
  if (argv && !carriesPlaceholder({ argv, placeholder })) ctx.addIssue({ code: 'custom', path: [key], message: key + ' must name its flag and contain ' + placeholder + '.' });
 }
});
export type CliDeclaration = z.infer<typeof cliDeclarationSchema>;
/** A carrier must hold the placeholder; a lone placeholder token would match any argv value equal to the choice. */
function carriesPlaceholder(required: { argv: readonly string[]; placeholder: string }): boolean {
 return required.argv.some(value => value.includes(required.placeholder)) && !(required.argv.length === 1 && required.argv[0] === required.placeholder);
}

/** Secure owner ingress. Only a successful match returns sanitized continuation text. */
export const tokenPasteSchema = {
 request: z.strictObject({ text: z.string().min(1).max(65536) }),
 response: z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('no-match') }),
  z.strictObject({ status: z.literal('ambiguous') }),
  z.strictObject({ status: z.literal('saved'), pluginId: idSchema, title: text, target: idSchema, text: z.string().max(65536) }),
 ]),
};
export type TokenPasteRequest = z.infer<typeof tokenPasteSchema.request>;
export type TokenPasteResult = z.infer<typeof tokenPasteSchema.response>;

/** Bounded, read-only installed package inspection; paths are always package relative. */
export const addonPackageFilesSchema = z.strictObject({
  files: z.array(z.strictObject({ relativePath: z.string().min(1).max(4096), sizeBytes: z.number().int().nonnegative(),
    content: z.string().max(262144).nullable(), omitted: z.enum(['binary', 'too-large', 'symlink', 'unreadable', 'secret']).nullable() })).max(256),
  truncated: z.boolean(),
  /** First file whose content looks like a secret; its content is withheld. */
  secretFile: z.string().min(1).max(4096).nullable().optional(),
});
export type AddonPackageFiles = z.infer<typeof addonPackageFilesSchema>;
export const addonPackageFilesQuerySchema = z.strictObject({ kind: addonKindSchema.describe('Kind of installed package to inspect.'), id: idSchema.regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/).refine(value => !value.includes('..')).describe('Installed package ID from addons_list.') });
