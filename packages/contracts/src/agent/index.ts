import { z } from "zod";
import { campaignMissingItemSchema } from "../launch/index.js";
import { appErrorSchema, callContextSchema, digestSchema, epochSchema, idSchema, scopeSchema } from "../values/index.js";
import { boundedJsonSchema, confirmationCardSchema, excludedAgentPluginIdsSchema, studioScreenSchema, toolCallSchema, toolResultSchema } from "../api/index.js";
export const runGrantMetadataSchema = z.strictObject({ grantId: idSchema, agentInstanceId: idSchema, scope: scopeSchema, conversationId: idSchema, runId: idSchema, capabilities: z.array(idSchema).max(100), expiresAt: epochSchema, revoked: z.boolean(), protocolVersion: z.literal(1), authenticationEpoch: epochSchema });
export type RunGrantMetadata = z.infer<typeof runGrantMetadataSchema>;
/** Service-control credential is never a scoped OM run grant. No token appears in event DTOs. */
export interface ServiceControlCredential { readonly kind: "service-control"; readonly bearer: string }
/** Sent only over authenticated service control. Model runtimes require runBearer; sandbox callers may omit it.
 * The run-scoped bearer authenticates OM requests, never the vendor; it must not enter events/history.
 */
export const startRunSchema = z.strictObject({ protocolVersion: z.literal(1), context: callContextSchema, agentInstanceId: idSchema, conversationId: idSchema, runId: idSchema, grant: runGrantMetadataSchema, prompt: z.string().min(1).max(65536), runBearer: z.string().min(1).max(8192).optional(), frontendSessionId: idSchema.optional(), frontendBindToken: z.string().min(1).max(8192).optional(), deadlineAt: epochSchema.optional(), excludedAgentPluginIds: excludedAgentPluginIdsSchema.optional(), screen: studioScreenSchema.optional() });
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
export interface AgentHealth { readonly protocolVersion: 1; readonly ready: boolean; readonly runtime: "unavailable" | "available" }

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
 page: '" is not a Studio page. Read navigation.list for the page IDs.',
 query: '. Use navigation.open with a tab.',
 component: '].props. Put fields directly beside id and component.',
 chartFallback: 'The chart could not be rendered. Studio displays its data as a table fallback.',
} as const;

export const phoneValidationReason = 'needs a valid number with an area code or country code';

const studioToolFailureReasonSchema = z.union([
 z.literal(studioToolFailureText.chartFallback),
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
 already_deleted: 'The requested record was already deleted.',
 no_connection: 'This tool needs a connected account.',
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

export const toolFailureDetailSchema = z.union([
 z.literal([...Object.values(toolFailureDetails), 'Image source blocked by outbound policy',
  'The ad account is halted.', 'A halt is pending for the ad account.',
  'Campaign account halted before any write was sent']),
 z.templateLiteral([
  z.string().regex(/^(?=.{1,160}$)[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*|\[[0-9]{1,6}\])*$/),
  ': ',
  z.enum(['must not be empty', 'is below the minimum', 'exceeds the maximum', 'use a supported value',
   'has the wrong type or is missing', 'has an invalid format', phoneValidationReason]),
 ]),
 studioToolFailureReasonSchema,
 browserFailureReasonSchema,
 z.templateLiteral(['Missing: ', campaignMissingItemSchema, missingCampaignFields]),
 z.templateLiteral(['"', z.string().regex(/^[A-Za-z0-9/_-]{1,120}$/), studioToolFailureText.page]),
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
export type OperationPoll = z.infer<typeof operationPollSchema>;

/** Browser invocations bind one frontend session and invocation ID to the originating run. */
export const frontendInvocationSchema = z.strictObject({ invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema, operationId: idSchema, name: idSchema, input: boundedJsonSchema });
export type FrontendInvocation = z.infer<typeof frontendInvocationSchema>;
export const frontendResultSchema = z.discriminatedUnion("status", [
 z.strictObject({ status: z.literal("completed"), invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema, output: boundedJsonSchema }),
 z.strictObject({ status: z.literal("failed"), invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema, error: appErrorSchema }),
]);
export type FrontendResult = z.infer<typeof frontendResultSchema>;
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
/** Rendered is an explicit browser acknowledgement, never inferred from silence. */
export const surfaceAcknowledgementSchema = z.discriminatedUnion("status", [
 z.strictObject({ status: z.literal("sent"), surfaceId: idSchema, invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema }),
 z.strictObject({ status: z.literal("rendered"), surfaceId: idSchema, invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema, charts: z.array(z.strictObject({ renderer: idSchema })).max(100).optional(),
  placement: z.enum(["chat", "playground"]).optional() }),
 z.strictObject({ status: z.literal("failed"), surfaceId: idSchema, invocationId: idSchema, runId: idSchema, frontendSessionId: idSchema, error: appErrorSchema }),
]);
export type SurfaceAcknowledgement = z.infer<typeof surfaceAcknowledgementSchema>;

/** Bounded terminal usage reported by the native runtime for display. */
export const reportedUsageSchema = z.strictObject({ inputTokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
 outputTokens: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(), costUsdMicros: z.string().regex(/^(0|[1-9][0-9]{0,29})$/).optional() });

/** Producers redact diagnostics before attaching them to a terminal event. */
export const assistantFailureDetailMaxChars = 500;
export const assistantFailureDetailSchema = z.string().trim().min(1).max(assistantFailureDetailMaxChars);
export const modelFailureSchema = z.strictObject({
 code: z.literal('unavailable'), detail: assistantFailureDetailSchema.optional(), usage: reportedUsageSchema.optional(),
});

 /** Closed categories with optional redacted diagnostics for the owner. */
export const cliFailureSchema = z.strictObject({ code: z.literal('unavailable'), category: z.enum([
 'missing_executable', 'login_required', 'unsupported_policy', 'unsupported_model', 'bridge_failed', 'timeout', 'cancelled', 'cli_failed',
]), detail: assistantFailureDetailSchema.optional(), usage: reportedUsageSchema.optional() });
export type CliFailure = z.infer<typeof cliFailureSchema>;

/** Allowlisted host identity only. OM/vendor server credentials cannot be projected into a CLI. */
export const cliHostEnvironmentSchema = z.strictObject({
 PATH: z.string().min(1).max(32768).regex(/^[^\0\r\n]+$/).optional(),
 HOME: z.string().min(1).max(4096).regex(/^\/[^\0\r\n]*$/).optional(),
 USER: z.string().min(1).max(256).regex(/^[^\0\r\n]+$/).optional(),
 LANG: z.string().max(256).optional(), LC_ALL: z.string().max(256).optional(), LC_CTYPE: z.string().max(256).optional(),
 CLAUDE_CONFIG_DIR: z.string().max(4096).regex(/^\/[^\0\r\n]*$/).optional(),
 CODEX_HOME: z.string().max(4096).regex(/^\/[^\0\r\n]*$/).optional(),
 XDG_CONFIG_HOME: z.string().max(4096).regex(/^\/[^\0\r\n]*$/).optional(),
});
export type CliHostEnvironment = z.infer<typeof cliHostEnvironmentSchema>;

/** Human-only ephemeral resource; never a run event or durable transcript payload. */
export const mcpUiSurfaceFrameSchema = z.strictObject({ type: z.literal('mcp-ui'), runId: idSchema,
 frontendSessionId: idSchema, resource: z.strictObject({ type: z.literal('resource'), resource: z.object({
 uri: z.string().startsWith('ui://').max(2048), mimeType: z.enum(['text/html', 'text/html;profile=mcp-app']), text: z.string().max(65536),
 }).catchall(boundedJsonSchema) }).catchall(boundedJsonSchema),
}).refine(value => new TextEncoder().encode(JSON.stringify(value.resource)).length <= 65536);
export type McpUiSurfaceFrame = z.infer<typeof mcpUiSurfaceFrameSchema>;
