// JINI gap: providerWire cannot merge a plugin's declared effort fragment with validated request fields taking precedence.
import { providerSafeToolSchema, withSchemaNote } from '@jini-ai/core/provider-tool-schema';
import { z } from 'zod';
import type { AssistantSettings, ModelProtocol, ModelProvider, Outcome } from '@open-marketing/contracts';

const jsonRecord = z.record(z.string(), z.json());
const messages = z.array(z.strictObject({ role: z.enum(['user', 'assistant']), content: z.union([z.string(), z.array(jsonRecord).max(100)]) })).min(1).max(1000);
/** The output limit every request is sent with at most. The embedded engine asks for 32,000, which some models refuse. */
const outputTokens = 16384;
const limit = z.number().int().min(1).max(32000);
// Sized for the embedded engine: its shell tool alone is described in 4,628 characters, and its own tools and a person's MCP servers join the app's.
const toolCount = 512;
const toolDescription = z.string().max(32768).optional();
const temperature = z.number().min(0).max(2).optional();
const topP = z.number().min(0).max(1).optional();
const topK = z.number().int().min(1).max(1000).optional();
const cacheControl = z.strictObject({ type: z.literal('ephemeral'), ttl: z.enum(['5m', '1h']).optional() }).optional();
const systemText = z.string().max(131072);
const anthropic = z.strictObject({ model: z.string().min(1).max(256), stream: z.literal(true), max_tokens: limit, messages,
 system: z.union([systemText, z.array(z.strictObject({ type: z.literal('text'), text: systemText, cache_control: cacheControl })).max(16)]).optional(),
 thinking: z.strictObject({ type: z.literal('adaptive'), block_binding: z.strictObject({ prefix_mismatch_behavior: z.enum(['drop_block', 'error']) }).optional() }).optional(),
 tool_choice: z.strictObject({ type: z.enum(['auto', 'any', 'none']) }).optional(), temperature, top_p: topP, top_k: topK,
 tools: z.array(z.strictObject({ name: z.string().min(1).max(256), description: toolDescription, input_schema: jsonRecord, strict: z.boolean().optional(),
  cache_control: cacheControl, eager_input_streaming: z.boolean().optional() })).max(toolCount).optional() });
const functionSchema = z.strictObject({ name: z.string().min(1).max(256), description: toolDescription, parameters: jsonRecord, strict: z.boolean().optional() });
/** GPT-5 and o-series models take max_completion_tokens; every other OpenAI-compatible model takes max_tokens. Exactly one is required. */
const openai = z.strictObject({ model: z.string().min(1).max(256), stream: z.literal(true), max_completion_tokens: limit.optional(), max_tokens: limit.optional(),
 stream_options: z.strictObject({ include_usage: z.literal(true) }), messages: z.array(jsonRecord).min(1).max(1000),
 reasoning_effort: z.string().max(40).optional(), tool_choice: z.enum(['auto', 'required', 'none']).optional(), temperature, top_p: topP,
 tools: z.array(z.strictObject({ type: z.literal('function'), function: functionSchema })).max(toolCount).optional() })
 .refine(body => (body.max_completion_tokens === undefined) !== (body.max_tokens === undefined), { message: 'Send exactly one of max_tokens or max_completion_tokens' });
const google = z.strictObject({ contents: z.array(jsonRecord).min(1).max(1000), systemInstruction: jsonRecord.optional(), tools: z.array(z.strictObject({ functionDeclarations: z.array(functionSchema.omit({ strict: true })).max(toolCount) })).max(1).optional(), toolConfig: z.strictObject({ functionCallingConfig: z.strictObject({ mode: z.enum(['AUTO', 'VALIDATED']) }) }).optional(), generationConfig: z.strictObject({ maxOutputTokens: limit, temperature, topP, topK }) });

const count = z.number().int().nonnegative().max(1e9);
const anthropicCounts = z.object({ input_tokens: count.optional(), output_tokens: count.optional(), cache_read_input_tokens: count.optional(), cache_creation_input_tokens: count.optional(), cache_creation: z.object({ ephemeral_5m_input_tokens: count, ephemeral_1h_input_tokens: count }).optional() });
const openaiCounts = z.object({ prompt_tokens: count, completion_tokens: count, prompt_tokens_details: z.object({ cached_tokens: count.optional() }).optional(), completion_tokens_details: z.object({ reasoning_tokens: count.optional() }).optional() });
const googleCounts = z.object({ promptTokenCount: count, candidatesTokenCount: count.optional(), thoughtsTokenCount: count.optional(), cachedContentTokenCount: count.optional(), toolUsePromptTokenCount: count.optional() });

/** Normalized totals include cached input and reasoning output. finished is the native end-marker prerequisite. */
export interface RequestUsage { input?: number; output?: number; cachedRead?: number; cacheWrite?: { '5m': number; '1h': number }; reasoning?: number; stopped: boolean; finished: boolean }
export function emptyUsage(): RequestUsage { return { stopped: false, finished: false }; }

/** Protocol paths/authentication are independent of installed provider IDs and endpoints. Azure is unsupported. */
export const modelProtocols = {
 anthropic: { inboundSuffix: '/v1/messages', upstreamPath: '/v1/messages', tokenHeader: 'x-api-key', requestSchema: anthropic,
  authHeaders: ({ apiKey }: { apiKey: string }): Record<string, string> => ({ 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }) },
 openai: { inboundSuffix: '/chat/completions', upstreamPath: '/v1/chat/completions', tokenHeader: 'authorization', requestSchema: openai,
  authHeaders: ({ apiKey }: { apiKey: string }): Record<string, string> => ({ authorization: 'Bearer ' + apiKey }) },
 google: { inboundSuffix: '/v1beta/models/{model}:streamGenerateContent', upstreamPath: '/v1beta/models/{model}:streamGenerateContent?alt=sse', tokenHeader: 'x-goog-api-key', requestSchema: google,
  authHeaders: ({ apiKey }: { apiKey: string }): Record<string, string> => ({ 'x-goog-api-key': apiKey }) },
} satisfies Partial<Record<ModelProtocol, unknown>>;
type SupportedProtocol = keyof typeof modelProtocols;

/** Match only a native suffix; the broker later binds provider/protocol/model to the frozen run.
 * O(path) parsing, with bounded decoded IDs. Malformed encoding returns no route.
 */
export function modelRoute(required: { path: string }): { providerId: string; protocol: SupportedProtocol; wireModel?: string } | undefined {
 const match = /^\/api\/agent\/v1\/model\/([^/]+)(\/.*)$/.exec(required.path);
 if (!match) return undefined;
 try {
  const providerId = decodeURIComponent(match[1]);
  if (!providerId.length || providerId.length > 256) return undefined;
  for (const protocol of Object.keys(modelProtocols) as SupportedProtocol[]) {
   const suffix = modelProtocols[protocol].inboundSuffix;
   if (suffix === match[2]) return { providerId, protocol };
  }
  const native = /^\/v1beta\/models\/([^/]+):streamGenerateContent$/.exec(match[2]);
  if (native) return { providerId, protocol: 'google', wireModel: decodeURIComponent(native[1]) };
 } catch { /* Malformed encoded identifiers cannot select a protocol. */ }
 return undefined;
}

/** A validated body wins recursively at every leaf; declared efforts can only supply missing fields.
 * O(body + fragment), bounded by the existing request/declaration schemas. No input mutation.
 */
function mergeEffort(required: { fragment: Record<string, unknown>; body: Record<string, unknown> }): Record<string, unknown> {
 const result = { ...required.fragment, ...required.body };
 for (const [key, value] of Object.entries(required.body)) {
  const body = plainObject({ value });
  const fragment = plainObject({ value: required.fragment[key] });
  if (body && fragment) result[key] = mergeEffort({ fragment, body });
 }
 return result;
}
function plainObject(required: { value: unknown }): Record<string, unknown> | undefined {
 const { value } = required;
 return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype ? value as Record<string, unknown> : undefined;
}

type Json = Record<string, unknown>;
const protocolTools: Record<SupportedProtocol, (required: { tool: Json }) => Json> = {
 anthropic: ({ tool }) => flatDeclaration({ declaration: tool, key: 'input_schema' }),
 openai: ({ tool }) => ({ ...tool, function: flatDeclaration({ declaration: tool.function as Json }) }),
 google: ({ tool }) => ({ ...tool, functionDeclarations: (tool.functionDeclarations as Json[]).map(declaration => flatDeclaration({ declaration })) }),
};
/** Anthropic and OpenAI answer 400 to a top-level combinator in a tool schema. This server broker
 * does not call Jini's provider adapters, so apply their shared projection here. Branch arguments
 * stay visible and tool execution still validates against the original schema. No input mutation.
 */
function flatDeclaration({ declaration, key = 'parameters' }: { declaration: Json; key?: string }): Json {
 const original = declaration[key] as Json;
 const { schema, note } = providerSafeToolSchema({ schema: original });
 if (schema === original) return declaration;
 const description = withSchemaNote(declaration.description as string | undefined, note);
 const properties = { ...plainObject({ value: schema.properties }) };
 const declared = plainObject({ value: original.properties });
 for (const [name, value] of Object.entries(properties)) {
  properties[name] = wireProperty({ value, declared: declared?.[name], alternatives: original.oneOf });
 }
 return { ...declaration, description, [key]: { ...schema, properties } };
}
/** Preserve the broker's nested literal choices and root precedence for conflicting branch types. */
function wireProperty({ value, declared, alternatives }: { value: unknown; declared: unknown; alternatives: unknown }): unknown {
 const definition = plainObject({ value });
 if (!definition) return value;
 const rootType = plainObject({ value: declared })?.type;
 if (rootType && Array.isArray(definition.allOf) && definition.allOf.some(item => {
  const type = plainObject({ value: item })?.type;
  return type && type !== rootType;
 })) return declared;
 if (!declared && Array.isArray(alternatives) && Array.isArray(definition.enum) && Object.keys(definition).length === 1) {
  return { anyOf: definition.enum.map(choice => ({ const: choice })) };
 }
 return value;
}
/** JINI gap: token-params has this rule but does not export it. */
const completionTokenModels = /^(?:gpt-5|o[134])(?:[.-]|$)/i;
const capped = ({ value }: { value: unknown }) => Math.min(value as number, outputTokens);
/** The embedded engine picks an output limit and a reasoning effort without knowing the model or the person's choice.
 * Send the limit chats always had, in the field the model accepts. Effort comes only from the person's setting. */
const modelSettings: Record<SupportedProtocol, (required: { body: Json }) => Json> = {
 anthropic: ({ body }) => ({ ...body, max_tokens: capped({ value: body.max_tokens }) }),
 openai({ body }) {
  const { max_tokens: older, max_completion_tokens: newer, reasoning_effort: _engineDefault, ...rest } = body;
  const field = newer !== undefined || completionTokenModels.test(body.model as string) ? 'max_completion_tokens' : 'max_tokens';
  return { ...rest, [field]: capped({ value: newer ?? older }) };
 },
 google({ body }) {
  const config = body.generationConfig as Json;
  return { ...body, generationConfig: { ...config, maxOutputTokens: capped({ value: config.maxOutputTokens }) } };
 },
};
/** Saved thinking is tied to the instructions and tools before it. When those change between turns, this setting drops
 * the old thinking instead of failing the chat, and the service accepts it only with this header. */
function featureHeaders({ body }: { body: Json }): Record<string, string> {
 return plainObject({ value: body.thinking })?.block_binding ? { 'anthropic-beta': 'thinking-binding-controls-2026-08-01' } : {};
}
/** Flatten every tool schema of an already validated native request. */
function upstreamBody({ protocol, body }: { protocol: SupportedProtocol; body: Json }): Json {
 const tools = body.tools as Json[] | undefined;
 return tools ? { ...body, tools: tools.map(tool => protocolTools[protocol]({ tool })) } : body;
}

/** Serialize one declared effort with body precedence, protocol auth and a declared origin.
 * @example providerRequest({ settings, declaration, body, apiKey });
 * @complexity O(body + fragment); no I/O. Unsupported protocols return a typed refusal.
 */
export function providerRequest(required: { settings: AssistantSettings; declaration: ModelProvider; body: Record<string, unknown>; apiKey: string }): Outcome<{ url: string; headers: Record<string, string>; body: string }> {
 if (required.declaration.protocol === 'azure') return { ok: false, error: { code: 'unavailable', message: 'Model protocol unavailable', retryable: false } };
 const protocol = modelProtocols[required.declaration.protocol];
 const model = required.declaration.models.find(model => model.id === required.settings.model)!;
 const fragment = model.efforts.find(effort => effort.id === required.settings.effort)?.request ?? {};
 return { ok: true, value: { url: required.declaration.endpoint + protocol.upstreamPath.replace('{model}', encodeURIComponent(required.settings.model)),
  headers: { ...protocol.authHeaders({ apiKey: required.apiKey }), ...featureHeaders(required) },
  body: JSON.stringify(upstreamBody({ protocol: required.declaration.protocol, body: mergeEffort({ fragment, body: modelSettings[required.declaration.protocol]({ body: required.body }) }) })) } };
}

/** Replace cumulative snapshots; normalize cache inclusivity and reasoning.
 * Invalid usage interrupts the stream; absent usage remains unknown. O(frame), <=64 KiB.
 */
export function captureUsage(required: { protocol: ModelProtocol; data: string; usage: RequestUsage }): void {
 const { usage, protocol, data } = required;
 if (data === '[DONE]' && protocol === 'openai') { usage.stopped = usage.finished; return; }
 if (!data) return;
 const frame = z.object({ type: z.string().optional(), message: z.object({ usage: anthropicCounts.optional() }).optional(), usage: z.unknown().optional(), usageMetadata: googleCounts.optional(), choices: z.array(z.object({ finish_reason: z.string().nullable().optional() })).optional(), candidates: z.array(z.object({ finishReason: z.string().optional() })).optional(), error: z.unknown().optional() }).parse(JSON.parse(data));
 if (frame.error || frame.type === 'error') throw new Error('Provider stream failed');
 if (protocol === 'anthropic') captureAnthropic({ frame, usage });
 if (protocol === 'openai') captureOpenAi({ frame, usage });
 if (protocol === 'google') captureGoogle({ frame, usage });
}
function captureOpenAi(required: { frame: { choices?: { finish_reason?: string | null }[]; usage?: unknown }; usage: RequestUsage }): void {
 const { frame, usage } = required;
 usage.finished ||= frame.choices?.some(choice => !!choice.finish_reason) ?? false;
 if (!frame.usage) return;
 const counts = openaiCounts.parse(frame.usage);
 usage.input = counts.prompt_tokens; usage.output = counts.completion_tokens;
 usage.cachedRead = counts.prompt_tokens_details?.cached_tokens;
 usage.reasoning = counts.completion_tokens_details?.reasoning_tokens;
}
function captureGoogle(required: { frame: { candidates?: { finishReason?: string }[]; usageMetadata?: z.infer<typeof googleCounts> }; usage: RequestUsage }): void {
 const { frame, usage } = required;
 usage.stopped ||= frame.candidates?.some(candidate => !!candidate.finishReason) ?? false;
 if (!frame.usageMetadata) return;
 const counts = frame.usageMetadata;
 usage.input = counts.promptTokenCount;
 usage.output = counts.candidatesTokenCount === undefined ? undefined : counts.candidatesTokenCount + (counts.thoughtsTokenCount ?? 0);
 usage.cachedRead = counts.cachedContentTokenCount;
 usage.reasoning = counts.thoughtsTokenCount;
}
/** Start input and final output are complementary; cache snapshots replace, rather than accumulate. */
function captureAnthropic(required: { frame: { type?: string; message?: { usage?: z.infer<typeof anthropicCounts> }; usage?: unknown }; usage: RequestUsage }): void {
 const { frame, usage } = required;
 usage.stopped ||= frame.type === 'message_stop';
 const raw = frame.type === 'message_start' ? frame.message?.usage : frame.usage;
 if (!raw) return;
 const counts = anthropicCounts.parse(raw);
 const previousInput = usage.input === undefined ? undefined : usage.input - cachedInput({ usage });
 usage.cachedRead = counts.cache_read_input_tokens ?? usage.cachedRead;
 captureCacheWrite({ counts, usage });
 const input = counts.input_tokens ?? previousInput;
 if (input !== undefined) usage.input = input + cachedInput({ usage });
 if (frame.type === 'message_delta') usage.output = counts.output_tokens ?? usage.output;
}
/** Input already served from, or written to, the cache; Anthropic counts it apart from input_tokens. */
function cachedInput({ usage }: { usage: RequestUsage }): number {
 return (usage.cachedRead ?? 0) + (usage.cacheWrite?.['5m'] ?? 0) + (usage.cacheWrite?.['1h'] ?? 0);
}
function captureCacheWrite(required: { counts: z.infer<typeof anthropicCounts>; usage: RequestUsage }): void {
 const { counts, usage } = required;
 if (counts.cache_creation_input_tokens === undefined) return;
 usage.cacheWrite = { '5m': counts.cache_creation?.ephemeral_5m_input_tokens ?? 0, '1h': counts.cache_creation?.ephemeral_1h_input_tokens ?? 0 };
}
