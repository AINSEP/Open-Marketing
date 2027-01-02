import { z } from "zod";
import { campaignMissingItemSchema } from "../launch/index.js";
import { appErrorSchema, callContextSchema, digestSchema, epochSchema, idSchema, scopeSchema } from "../values/index.js";
import { boundedJsonSchema, confirmationCardSchema, excludedAgentPluginIdsSchema, replyLengthSchema, studioScreenSchema, toolCallSchema, toolResultSchema } from "../api/index.js";
export const runGrantMetadataSchema = z.strictObject({ grantId: idSchema, agentInstanceId: idSchema, scope: scopeSchema, conversationId: idSchema, runId: idSchema, capabilities: z.array(idSchema).max(100), expiresAt: epochSchema, revoked: z.boolean(), protocolVersion: z.literal(1), authenticationEpoch: epochSchema });
export type RunGrantMetadata = z.infer<typeof runGrantMetadataSchema>;
/** Service-control credential is never a scoped OM run grant. No token appears in event DTOs. */
export interface ServiceControlCredential { readonly kind: "service-control"; readonly bearer: string }
/** Sent only over authenticated service control. Model runtimes require runBearer; sandbox callers may omit it.
 * The run-scoped bearer authenticates OM requests, never the vendor; it must not enter events/history.
 */
export const startRunSchema = z.strictObject({ protocolVersion: z.literal(1), context: callContextSchema, agentInstanceId: idSchema, conversationId: idSchema, runId: idSchema, grant: runGrantMetadataSchema, prompt: z.string().min(1).max(65536),
 /** The message as the chat stores it, when `prompt` differs: composer hints left out, secrets masked. Later turns read this text. */
 savedText: z.string().max(65536).optional(), runBearer: z.string().min(1).max(8192).optional(), frontendSessionId: idSchema.optional(), frontendBindToken: z.string().min(1).max(8192).optional(), deadlineAt: epochSchema.optional(), excludedAgentPluginIds: excludedAgentPluginIdsSchema.optional(), screen: studioScreenSchema.optional(), replyLength: replyLengthSchema.optional() });
export const watchCapability = 'om.watch.run';
export const watchMessageSchema = z.discriminatedUnion('phase', [
 z.strictObject({ phase: z.literal('offer'), runId: idSchema }),
 z.strictObject({ phase: z.literal('stage'), runId: idSchema, call: toolCallSchema }),
 z.strictObject({ phase: z.literal('submit'), runId: idSchema, operationId: idSchema }),
 z.strictObject({ phase: z.literal('review'), runId: idSchema, card: confirmationCardSchema }),
]);
export type WatchMessage = z.infer<typeof watchMessageSchema>;
export type StartRunRequest = z.infer<typeof startRunSchema>;
export const cancelRunSchema = z.strictObject({ protocolVersion: z.literal(1), runId: idSchema, reason: z.enum(["owner", "expired", "revoked", "shutdown"]) });
export type CancelRunRequest = z.infer<typeof cancelRunSchema>;
export const eventCursorSchema = epochSchema;
export const runEventSchema = z.strictObject({ protocolVersion: z.literal(1), eventId: idSchema, runId: idSchema, sequence: eventCursorSchema, correlationId: idSchema, traceId: idSchema, kind: z.enum(["started", "delta", "tool_requested", "tool_result", "agent_plugins", "cancelled", "ended", "error"]), operationId: idSchema.optional(), argumentsDigest: digestSchema.optional(), incidentId: z.string().regex(/^ERR-(?:[A-F0-9]{4}-){3}[A-F0-9]{4}$/).optional(), payload: z.json() });
export type RunEvent = z.infer<typeof runEventSchema>;
export const eventSubscriptionSchema = z.strictObject({ runId: idSchema, after: eventCursorSchema, limit: z.number().int().min(1).max(1000) });
export type EventSubscription = z.infer<typeof eventSubscriptionSchema>;
export interface RunReceipt { readonly runId: string; readonly status: "requested" | "pending" }
export interface CancellationReceipt { readonly runId: string; readonly status: "requested" | "cancelled" }

/** Typed payloads are additive: legacy runEventSchema remains compatible with sandbox events. */
export const toolDisplayNameSchema = z.string().trim().min(1).max(200).regex(/^[^\p{Cc}\p{Cf}]+$/u);
export const toolRequestedPayloadSchema = z.strictObject({ type: z.literal("tool_requested"), call: toolCallSchema, displayName: toolDisplayNameSchema.optional() });
export type ToolRequestedPayload = z.infer<typeof toolRequestedPayloadSchema>;
/** Public failure reasons are authored here; tool and transport diagnostics are untrusted. */
export const toolFailureReasons = {
 not_implemented: 'This tool is not implemented.',
 invalid_input: 'Check the tool arguments and try again.',
 unauthenticated: 'Authentication is required for this tool.',
 forbidden: 'This tool call was denied.',
 unavailable: 'This tool or its connection is unavailable.',
 conflict: 'The request conflicts with the current state.',
 cancelled: 'The tool call was cancelled.',
 expired: 'The tool request expired.',
 protocol_mismatch: 'The tool returned an unexpected response.',
 limit_exceeded: 'The tool exceeded a size or usage limit.',
} as const satisfies Record<z.infer<typeof appErrorSchema>['code'], string>;

export const studioToolFailureText = {
 localControlOnly: 'This control cannot be clicked by the assistant. Use the tool catalog for business actions.',
 localControlUnavailable: 'Control is unavailable to the page driver',
 localRunUnavailable: 'No live run is bound to this page',
 localPreview: 'Previews show only Media images. Save a file with media_import_file or a web image with media_import_from_url, then use the returned displayUrl.',
 page: '" is not a Studio page. Read navigation.list for the page IDs.',
 query: '. Use navigation.open with a tab.',
 component: '].props. Put fields directly beside id and component.',
 chartFallback: 'The chart could not be rendered. Studio displays its data as a table fallback.',
 chartProblemPrefix: 'Cannot draw this chart: ',
 heatmapColumnPrefix: 'Heatmap column "',
 heatmapColumnSuffix: '" must contain numeric values.',
} as const;

/** The only image address the chat card draws. The server refuses a render it could not show. */
export const mediaContentUrlPattern = /^\/api\/media\/[A-Za-z0-9._~%-]{1,200}\/content$/;

export const phoneValidationReason = 'needs a valid number with an area code or country code';

const studioToolFailureReasonSchema = z.union([
 z.literal([studioToolFailureText.chartFallback, studioToolFailureText.localControlOnly,
  studioToolFailureText.localControlUnavailable, studioToolFailureText.localRunUnavailable]),
 z.templateLiteral([studioToolFailureText.heatmapColumnPrefix, z.string().regex(/^[\p{L}\p{N}_. -]{1,120}$/u), studioToolFailureText.heatmapColumnSuffix]),
 z.templateLiteral([studioToolFailureText.chartProblemPrefix, z.union([
  z.literal('a combo chart needs at least two series: the first is drawn as bars, the second as a line'),
  z.string().regex(/^a (?:funnel|heatmap|combo) chart needs (?:a categoryKey|at least one series|at least one data row|at least one number to draw)$/),
 ]), '.']),
 z.string().regex(/^Cannot draw this chart: a funnel chart needs a value above zero in column "[\p{L}\p{N}_. -]{1,120}"\.$/u),
 z.string().regex(/^Cannot draw this chart: data row [1-9][0-9]{0,3}, column "[\p{L}\p{N}_. -]{1,120}" must be a (?:number of zero or more|finite number or null)\.$/u),
 z.templateLiteral(['Invalid ', z.enum(['query', 'query.tab']), studioToolFailureText.query]),
 z.templateLiteral(['Invalid components[', z.string().regex(/^[0-9]{1,2}$/), studioToolFailureText.component]),
]);

const missingCampaignFields = z.union([
 z.literal(''),
 z.templateLiteral([', ', campaignMissingItemSchema]),
 z.templateLiteral([', ', campaignMissingItemSchema, ', ', campaignMissingItemSchema]),
]);
export const toolFailureDetails = {
 not_found: 'The requested record was not found.',
 report_not_found: 'The saved report was not found.',
 tool_not_found: 'This tool is not available in this chat. Use search_tools to find available tools.',
 file_not_found: 'The file was not found among the documents available to this chat.',
 already_deleted: 'The requested record was already deleted.',
 no_connection: 'This tool needs a connected account.',
 platform_refused: 'The ad platform refused the campaign, so nothing was created.',
} as const;

export const unsentRequestDetail = 'Open Marketing did not send this request.';
export const schedulerRefusalDetail = 'The scheduler refused this request.';
export const calendarRefusalDetail = 'The calendar refused this request.';
/** The tool ran and its reply failed our check. The field after it holds names and indexes only. */
export const toolResultInvalidDetail = 'The tool ran, but its result was not valid. Changing the arguments will not fix this; check the current state before calling again. Field: ';
export const browserDownloadMessage = 'This link starts a file download. Open the browser Downloads folder and attach the file to this chat. Download is starting.';
/** Refusals of a local file import. Only listed text reaches the user, so the tool sends these exact strings. */
export const localImportFailureText = {
 document: 'Save a supported image or document, such as PNG, PDF or Markdown, then try again.',
 video: 'Save a supported image, video or document, such as PNG, MP4, PDF or Markdown, then try again.',
 videoUnavailable: 'Video import is unavailable here.',
 outside: 'Copy the file into this conversation’s working directory, then call media_import_file on that copy. Link the returned displayUrl, never a file path.',
} as const;
/** One line of authored text, so a refusal can carry the site, account or next step. */
const failureLine = z.string().regex(/^.{1,1000}$/);
/** A browser refusal must reach the user with its reason: what stopped the action and what to do next. */
const browserFailureReasonSchema = z.union([
 z.literal(['Get approval for this exact post before clicking.', 'The post changed after approval. Ask for approval of the updated version before clicking.',
  'Ask the owner to approve this while they are here.', 'The owner must confirm the posting account.']),
 z.templateLiteral(['browser.', z.string().regex(/^[a-z_]{1,40}$/)]),
 z.templateLiteral(['browser.', z.string().regex(/^[a-z_]{1,40}$/), ': ', failureLine]),
 z.templateLiteral(['Switch to ', failureLine, ' in Chrome, then tell me.']),
 z.templateLiteral(['Open the account menu on ', failureLine, ' so I can see which account is signed in, then tell me.']),
]);

const failureField = z.string().regex(/^(?=.{1,160}$)[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*|\[[0-9]{1,6}\])*$/);

export const toolFailureDetailSchema = z.union([
 z.literal([...Object.values(toolFailureDetails), browserDownloadMessage, studioToolFailureText.localPreview, ...Object.values(localImportFailureText), 'Image source blocked by outbound policy',
  'The ad account is halted.', 'A halt is pending for the ad account.',
  'Campaign account halted before any write was sent',
  'Address belongs to another contact. Merge the contacts if they are the same person.',
  'This contact already has that address. Use om_contacts_remove_address to remove the old one.',
  'Saved address has already changed']),
 z.templateLiteral([
  failureField,
  ': ',
  z.enum(['must not be empty', 'is below the minimum', 'exceeds the maximum', 'use a supported value',
   'has the wrong type or is missing', 'has an invalid format', phoneValidationReason]),
 ]),
 z.templateLiteral([failureField, z.enum([': choose one of ', ': provide exactly one of ']), z.string().regex(/^[A-Za-z0-9_-]{1,48}(?:, [A-Za-z0-9_-]{1,48}){0,11}$/)]),
 studioToolFailureReasonSchema,
 browserFailureReasonSchema,
 z.templateLiteral([`${toolFailureDetails.platform_refused} `, failureLine]),
 z.templateLiteral(['Missing: ', campaignMissingItemSchema, missingCampaignFields]),
 z.templateLiteral(['"', z.string().regex(/^[A-Za-z0-9/_-]{1,120}$/), studioToolFailureText.page]),
 z.templateLiteral([`${unsentRequestDetail} `, failureLine]),
 z.templateLiteral([`${schedulerRefusalDetail} `, failureLine]),
 z.templateLiteral([`${calendarRefusalDetail} `, failureLine]),
 z.templateLiteral([toolResultInvalidDetail, failureField]),
]);

export const toolResultPayloadSchema = z.strictObject({
 type: z.literal("tool_result"),
 operationId: idSchema,
 result: z.union([toolResultSchema, z.strictObject({
  status: z.literal("failed"),
  error: z.strictObject({ code: appErrorSchema.shape.code, message: z.union([toolFailureDetailSchema, z.literal([
   ...Object.values(toolFailureReasons), "OM tool call failed.", "The tool arguments need correction.",
   "The tool request is not in the expected format.", "Open Marketing could not record the tool result.",
   "Plugin guidance is excluded in this conversation.",
  ])]) }),
 }), z.strictObject({
  status: z.literal("unknown"),
  error: z.strictObject({ code: appErrorSchema.shape.code, message: z.literal("OM could not verify the outcome. Reconcile before retrying.") }),
 })]),
});
export type ToolResultPayload = z.infer<typeof toolResultPayloadSchema>;
export const approvalPayloadSchema = z.discriminatedUnion("type", [
 z.strictObject({ type: z.literal("confirmation"), card: confirmationCardSchema.refine(card => boundedJsonSchema.safeParse(card.arguments).success, "Confirmation arguments exceed JSON limits") }),
 z.strictObject({ type: z.literal("confirmation_resolved"), cardId: idSchema, operationId: idSchema, status: z.enum(["completed", "cancelled", "interrupted", "unknown"]) }),
]);
export type ApprovalPayload = z.infer<typeof approvalPayloadSchema>;
/** The live strip receives cumulative snapshots of delivered instruction sources only. */
export const agentPluginUsageLimit = 24;
export const agentPluginUsageItemSchema = z.strictObject({
 id: idSchema, name: toolDisplayNameSchema,
});
export type AgentPluginUsageItem = z.infer<typeof agentPluginUsageItemSchema>;
export const agentPluginsPayloadSchema = z.strictObject({
 type: z.literal('agent_plugins'), conversationId: idSchema,
 state: z.strictObject({ decision: z.null(), excluded: z.tuple([]) }),
 plugins: agentPluginUsageItemSchema.array().max(agentPluginUsageLimit)
  .refine(plugins => new Set(plugins.map(plugin => plugin.id)).size === plugins.length),
});
export type AgentPluginsPayload = z.infer<typeof agentPluginsPayloadSchema>;

/** Polling is cancellable via the caller's signal. deadlineAt MUST equal the run's deadline. */
export const operationPollSchema = z.strictObject({ operationId: idSchema, intervalMs: z.number().int().min(1000).max(60000), deadlineAt: epochSchema });

/** Browser invocations bind one frontend session and invocation ID to the originating run. */
export const frontendInvocationSchema = z.strictObject({ invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema, operationId: idSchema, name: idSchema, input: boundedJsonSchema });
export const frontendResultSchema = z.discriminatedUnion("status", [
 z.strictObject({ status: z.literal("completed"), invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema, output: boundedJsonSchema }),
 z.strictObject({ status: z.literal("failed"), invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema, error: appErrorSchema }),
]);
export { a2uiSurfacePayloadSchema, type A2uiSurfacePayload } from '../api/index.js';
/** Rendered is an explicit browser acknowledgement, never inferred from silence. */
export const surfaceAcknowledgementSchema = z.discriminatedUnion("status", [
 z.strictObject({ status: z.literal("sent"), surfaceId: idSchema, invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema }),
 z.strictObject({ status: z.literal("rendered"), surfaceId: idSchema, invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema, charts: z.array(z.strictObject({ renderer: idSchema })).max(100).optional(),
  placement: z.enum(["chat", "playground"]).optional() }),
 z.strictObject({ status: z.literal("failed"), surfaceId: idSchema, invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema, error: appErrorSchema }),
]);
export type SurfaceAcknowledgement = z.infer<typeof surfaceAcknowledgementSchema>;

/** Bounded terminal usage reported by the native runtime for display.
 * Not strict on purpose: terminal events saved by older versions carry more fields, which are dropped here. */
const reportedCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional();
export const reportedUsageSchema = z.object({ inputTokens: reportedCount, outputTokens: reportedCount,
 cacheReadTokens: reportedCount, cacheWriteTokens: reportedCount, reasoningTokens: reportedCount });
export type ReportedUsage = z.infer<typeof reportedUsageSchema>;

/** What only the CLI runner knows about a turn: the model the CLI said it used, and how often it was started again. */
export const cliRunSchema = z.object({
 nativeEvent: z.object({ eventId: z.string().max(288).regex(/^[\w.:-]+:\d+$/), kind: z.enum(['end', 'error']),
  status: z.enum(['succeeded', 'failed', 'canceled']).optional(), code: z.number().int().nullable().optional(),
  reason: z.enum(['max_tool_turns', 'stop', 'length', 'cancelled', 'error']).optional() }).optional(), model: z.string().max(200).optional(), retries: z.number().int().min(1).max(100).optional(),
 /** When a CLI run first reached each point of its start (epoch ms), to explain the wait before an answer. */
 stages: z.array(z.object({ name: z.string().max(60), at: z.number().int().nonnegative() })).max(32).optional() });
export type CliRunReport = z.infer<typeof cliRunSchema>;

/** Producers redact diagnostics before attaching them to a terminal event. */
export const assistantFailureDetailMaxChars = 500;
export const assistantFailureDetailSchema = z.string().trim().min(1).max(assistantFailureDetailMaxChars);
/** Why the AI service itself refused a run, in Jini's `classifyAgentServiceFailure` names. */
export const serviceFailureSchema = z.enum(['AGENT_AUTH_REQUIRED', 'RATE_LIMITED', 'UPSTREAM_UNAVAILABLE']);
export type ServiceFailure = z.infer<typeof serviceFailureSchema>;
export const modelFailureSchema = z.strictObject({
 category: serviceFailureSchema.optional(),
 code: z.literal('unavailable'), detail: assistantFailureDetailSchema.optional(), usage: reportedUsageSchema.optional(),
});

 /** Closed categories with optional redacted diagnostics for the owner. */
export const cliFailureSchema = z.strictObject({ code: z.literal('unavailable'), category: z.enum([
 'missing_executable', 'login_required', 'unsupported_policy', 'unsupported_model', 'bridge_failed', 'timeout', 'cancelled', 'cli_failed', ...serviceFailureSchema.options,
]), detail: assistantFailureDetailSchema.optional(), usage: reportedUsageSchema.optional(), cliRun: cliRunSchema.optional() });
export type CliFailure = z.infer<typeof cliFailureSchema>;

/** An absolute host path: POSIX `/…`, or on Windows a drive (`C:\…`, `C:/…`) or UNC (`\\server\share`) path.
 * The agent and its server share one host, so a Windows form only reaches the schema on Windows. */
const hostAbsolutePath = /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\/\0\r\n])[^\0\r\n]*$/;

/** Allowlisted host identity only. OM/vendor server credentials cannot be projected into a CLI. */
export const cliHostEnvironmentSchema = z.strictObject({
 PATH: z.string().min(1).max(32768).regex(/^[^\0\r\n]+$/).optional(),
 HOME: z.string().min(1).max(4096).regex(hostAbsolutePath).optional(),
 USER: z.string().min(1).max(256).regex(/^[^\0\r\n]+$/).optional(),
 LANG: z.string().max(256).optional(), LC_ALL: z.string().max(256).optional(), LC_CTYPE: z.string().max(256).optional(),
 CLAUDE_CONFIG_DIR: z.string().max(4096).regex(hostAbsolutePath).optional(),
 CODEX_HOME: z.string().max(4096).regex(hostAbsolutePath).optional(),
 XDG_CONFIG_HOME: z.string().max(4096).regex(hostAbsolutePath).optional(),
});
export type CliHostEnvironment = z.infer<typeof cliHostEnvironmentSchema>;

/** Windows system variables the agent process and the engine it starts need: without SystemRoot, Winsock cannot load and the agent
 * cannot listen; TEMP/TMP and the per-user folders keep tmpdir() and homedir() working. None carries a credential.
 * Other platforms get nothing, so the POSIX child environment stays the strict projection above.
 * @example windowsRuntimeEnvironment({ env: { SystemRoot: 'C:\\Windows' }, platform: 'win32' }) // { SystemRoot: 'C:\\Windows' }
 */
export function windowsRuntimeEnvironment(required: { env: Readonly<Record<string, string | undefined>>; platform: string }): Record<string, string> {
 if (required.platform !== 'win32') return {};
 return Object.fromEntries(windowsRuntimeKeys.flatMap(key => {
  const value = required.env[key];
  return value && /^[^\0\r\n]{1,32768}$/.test(value) ? [[key, value]] : [];
 }));
}
const windowsRuntimeKeys = ['SystemRoot', 'windir', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'PATHEXT', 'COMSPEC'] as const;

/** Human-only ephemeral resource; never a run event or durable transcript payload. */
export const mcpUiSurfaceFrameSchema = z.strictObject({ type: z.literal('mcp-ui'), runId: idSchema,
 frontendSessionId: idSchema, resource: z.strictObject({ type: z.literal('resource'), resource: z.object({
 uri: z.string().startsWith('ui://').max(2048), mimeType: z.enum(['text/html', 'text/html;profile=mcp-app']), text: z.string().max(65536),
 }).catchall(boundedJsonSchema) }).catchall(boundedJsonSchema),
}).refine(value => new TextEncoder().encode(JSON.stringify(value.resource)).length <= 65536);
export type McpUiSurfaceFrame = z.infer<typeof mcpUiSurfaceFrameSchema>;

/** The server tool behind the card a CLI's own delete or personal MCP call waits for. It does nothing
 * but record the owner's answer; the CLI performs the action. */
export const agentActionApprovalName = 'om_agent_action_approval';
const cardText = z.string().trim().min(1).max(2048);
export const agentActionApprovalSchema = z.strictObject({ action: z.enum(['delete', 'personal_tool']),
 title: z.string().trim().min(1).max(320), description: cardText, warning: cardText,
 details: z.array(z.strictObject({ label: z.string().min(1).max(200), value: z.string().max(16384) })).max(50) });
export type AgentActionApproval = z.infer<typeof agentActionApprovalSchema>;
