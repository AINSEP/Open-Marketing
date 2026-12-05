import { matchesRoute } from './route-match.js';
import { z } from 'zod';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ListResourcesRequestSchema, ReadResourceRequestSchema, McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { mcpRequestSchema, parseBoundary, notImplemented, runEventSchema, idSchema, toolCallSchema, toolSearchSchema } from "@open-marketing/contracts";
import type { Outcome, RunGrantMetadata, ClockPort, RunEvent, AssistantContext } from "@open-marketing/contracts";
import type { CallContext, IdPort } from '@open-marketing/contracts';
import { discoveryTools } from '../om-tools.js';
import { assistantUiToolNames } from '../ui-tools.js';
import type { OmTools } from '../om-tools.js';
import type { HttpRequest, HttpResponse } from "../ports.js";
export interface RunGrantVerifierPort { verify(required: { authorization: string | undefined }): Promise<Outcome<RunGrantMetadata>> }
/** Fixed local sandbox callbacks. Grant verification and exact route binding precede these effects. */
export interface SandboxCallbacks {
 context(required: { grant: RunGrantMetadata }): Promise<Outcome<AssistantContext | { mode: 'local-sandbox' }>>;
 document?(required: { grant: RunGrantMetadata; assetId: string; signal?: AbortSignal }): Promise<Outcome<{ bytes: Uint8Array; contentType: string }>>;
 record(required: { grant: RunGrantMetadata; event: RunEvent }): Promise<Outcome<{ recorded: true }>>;
}
/** Scope comes only from server-verified run grants. No body can widen authority or answer cards. */
export async function handleOmRequest(required: { request: HttpRequest; grants: RunGrantVerifierPort; clock: ClockPort; callbacks?: SandboxCallbacks; tools?: OmTools; ids?: IdPort }): Promise<HttpResponse> {
 const grant = await required.grants.verify({ authorization: required.request.authorization });
 if (!grant.ok) return { status: 401, body: grant };
 const metadata = grant.value;
 if (metadata.revoked || metadata.expiresAt <= required.clock.now({})) return { status: 403, body: { ok: false, error: { code: "expired", message: "Run authority unavailable", retryable: false } } };
 if (required.tools && metadata.capabilities.includes('tools')) return toolRequest({ ...required, tools: required.tools, grant: metadata });
 if (required.callbacks) return sandboxRequest({ ...required, callbacks: required.callbacks, grant: metadata });
 if (required.request.path !== "/api/agent/v1/mcp") return { status: 403, body: { ok: false, error: { code: "forbidden", message: "OM route unavailable", retryable: false } } };
 const parsed = parseBoundary({ schema: mcpRequestSchema, input: required.request.body });
 if (!parsed.ok) return { status: 400, body: parsed };
 return { status: 501, body: notImplemented({ operation: "server.om.mcp" }) };
}

/** Identity is derived from the run bearer. Header tracing cannot widen scope or principal. */
function toolContext(required: { grant: RunGrantMetadata; request: HttpRequest }): CallContext {
 const correlation = idSchema.safeParse(required.request.headers?.['x-correlation-id']);
 const trace = idSchema.safeParse(required.request.headers?.['x-trace-id']);
 return { scope: required.grant.scope, runId: required.grant.runId,
  principal: { kind: 'agent', runId: required.grant.runId, agentInstanceId: required.grant.agentInstanceId },
  correlationId: correlation.success ? correlation.data : required.grant.grantId, traceId: trace.success ? trace.data : required.grant.grantId };
}
async function toolRequest(required: { request: HttpRequest; tools: OmTools; grant: RunGrantMetadata; callbacks?: SandboxCallbacks; ids?: IdPort }): Promise<HttpResponse> {
 const context = toolContext(required);
 if (matchesRoute({ request: required.request, route: 'POST /api/agent/v1/mcp' })) return mcpRequest({ ...required, context });
 const prefix = '/api/agent/v1/runs/' + encodeURIComponent(required.grant.runId) + '/operations/';
 if (required.request.method === 'GET' && required.request.path.startsWith(prefix)) return operationRequest({ ...required, context, prefix });
 if (required.callbacks) return sandboxRequest({ ...required, callbacks: required.callbacks });
 return { status: 403, body: notImplemented({ operation: 'server.om.route' }) };
}
async function operationRequest(required: { request: HttpRequest; tools: OmTools; context: CallContext; prefix: string }): Promise<HttpResponse> {
 const suffix = required.request.path.slice(required.prefix.length);
 const match = /^([^/]+)(\/card)?$/.exec(suffix);
 if (!match) return { status: 400, body: notImplemented({ operation: 'server.om.operation' }) };
 const parsed = operationId({ segment: match[1] });
 if (!parsed.ok) return { status: 400, body: parsed };
 const input = { context: required.context, operationId: parsed.value };
 switch (required.request.method + ' /api/agent/v1/runs/:id/operations/:operationId' + (match[2] ?? '')) {
  case 'GET /api/agent/v1/runs/:id/operations/:operationId/card': return operationResponse({ result: await required.tools.card(input) });
  case 'GET /api/agent/v1/runs/:id/operations/:operationId': return operationResponse({ result: await required.tools.operation(input) });
  default: return { status: 400, body: notImplemented({ operation: 'server.om.operation' }) };
 }
}
function operationResponse({ result }: { result: Outcome<unknown> }): HttpResponse {
 return { status: result.ok ? 200 : 403, body: result };
}
/** Decode exactly once; separators, control bytes and dot segments are never operation IDs. */
function operationId(required: { segment: string }): Outcome<string> {
 try { return parseBoundary({ schema: idSchema.refine(value => value !== '.' && value !== '..' && !/[\x00-\x1f/\\]/.test(value)), input: decodeURIComponent(required.segment) }); }
 catch { return { ok: false, error: { code: 'invalid_input', message: 'Invalid operation ID', retryable: false } }; }
}

/** Meta-tools share the same catalog/dispatcher as owner HTTP. No recursive run/history tools. */
export async function callDiscoveryTool(required: { tools: OmTools; context: CallContext; name: string; input: unknown; signal?: AbortSignal }): Promise<Outcome<unknown>> {
 switch (required.name) {
  case 'search_tools': {
   const parsed = parseBoundary({ schema: toolSearchSchema, input: required.input });
   return parsed.ok ? required.tools.list({ context: required.context, ...parsed.value }) : parsed;
  }
  case 'describe_tool': {
   const parsed = parseBoundary({ schema: z.strictObject({ name: idSchema }), input: required.input });
   return parsed.ok ? required.tools.describe({ context: required.context, name: parsed.value.name }) : parsed;
  }
  case 'execute_tool': {
   const parsed = parseBoundary({ schema: toolCallSchema, input: required.input });
   return parsed.ok ? required.tools.dispatch({ context: required.context, call: parsed.value, signal: required.signal }) : parsed;
  }
  default: return notImplemented({ operation: 'server.om.discovery-tool' });
 }
}

async function mcpToolCatalog(required: { tools: OmTools; context: CallContext }) {
 const ui = await required.tools.list({ context: required.context, names: assistantUiToolNames, limit: assistantUiToolNames.length });
 const tools = ui.ok ? [...discoveryTools, ...ui.value] : discoveryTools;
 return { tools: tools.map(tool => ({ name: tool.name, description: tool.description,
  inputSchema: { ...tool.inputSchema, type: 'object' as const },
  annotations: { readOnlyHint: tool.effects.every(effect => effect === 'read'), openWorldHint: false } })) };
}

/** The CLI bridge and API runtime mint the RPC ID before calling this run-scoped endpoint. */
function callMcpTool(required: { tools: OmTools; context: CallContext; name: string; input: unknown; signal?: AbortSignal; operationId: string }): Promise<Outcome<unknown>> {
 if (!assistantUiToolNames.includes(required.name)) return callDiscoveryTool(required);
 const parsed = parseBoundary({ schema: toolCallSchema, input: { name: required.name, input: required.input, operationId: required.operationId } });
 return parsed.ok ? required.tools.dispatch({ ...required, call: parsed.value }) : Promise.resolve(parsed);
}

/** SDK-backed JSON-RPC on the existing authenticated JSON HTTP surface. One request owns one
 * SDK server/transport; no ambient session registry or vendor configuration crosses this boundary.
 * Disconnect closes observation; execute_tool returns pending immediately, never holds the card here.
 * @complexity One SDK dispatch, <=100 descriptors or <=64 KiB tool output; no retries.
 */
async function mcpRequest(required: { request: HttpRequest; tools: OmTools; context: CallContext; ids?: IdPort }): Promise<HttpResponse> {
 const body = required.request.readBody ? await required.request.readBody({}) : { ok: true as const, value: required.request.body };
 const parsed = body.ok ? parseBoundary({ schema: mcpRequestSchema, input: body.value }) : body;
 if (!parsed.ok) return { status: 400, body: parsed };
 const response = Promise.withResolvers<HttpResponse>();
 const server = new Server({ name: 'Open Marketing', version: '0.0.0' }, { capabilities: { tools: {}, resources: {} } });
 const transport: Transport = { async start() {}, async close() { this.onclose?.(); },
  async send(message) { response.resolve({ status: 200, body: message }); } };
 server.setRequestHandler(ListToolsRequestSchema, () => mcpToolCatalog(required));
 server.setRequestHandler(CallToolRequestSchema, async input => {
  const result = await callMcpTool({ ...required, operationId: String(parsed.value.id), name: input.params.name, input: input.params.arguments ?? {}, signal: required.request.signal });
  return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: !result.ok };
 });
 server.setRequestHandler(ListResourcesRequestSchema, async () => {
  const guide = await required.tools.describe({ context: required.context, name: 'site_guide' });
  if (!guide.ok) throw new McpError(ErrorCode.InternalError, 'Site guide unavailable');
  return { resources: [{ uri: 'jini://site-guide', name: 'Open Marketing site guide', mimeType: 'application/json' }] };
 });
 server.setRequestHandler(ReadResourceRequestSchema, async input => {
  if (input.params.uri !== 'jini://site-guide') throw new McpError(ErrorCode.InvalidParams, 'Unknown resource URI');
  if (!required.ids) throw new McpError(ErrorCode.InternalError, 'Site guide IDs unavailable');
  const result = await required.tools.dispatch({ context: required.context, signal: required.request.signal,
   call: { name: 'site_guide', input: { operation: 'overview' }, operationId: required.ids.next({}) } });
  if (!result.ok || result.value.status !== 'completed') throw new McpError(ErrorCode.InternalError, 'Site guide unavailable');
  return { contents: [{ uri: 'jini://site-guide', mimeType: 'application/json', text: JSON.stringify(result.value.output) }] };
 });
 const abort = () => response.resolve({ status: 499, body: { ok: false, error: { code: 'cancelled', message: 'MCP request cancelled', retryable: false } } });
 required.request.signal?.addEventListener('abort', abort, { once: true });
 try {
  if (required.request.signal?.aborted) return { status: 499, body: notImplemented({ operation: 'server.om.cancelled' }) };
  await server.connect(transport);
  transport.onmessage?.(parsed.value);
  return await response.promise;
 } catch { return { status: 502, body: notImplemented({ operation: 'server.om.mcp.protocol' }) }; }
 finally { required.request.signal?.removeEventListener('abort', abort); await server.close(); }
}

/** Run identity comes from the credential; no client body/query may widen it. All other
 * operations (including MCP/tools/model/conversions/owner approvals) deny in this sandbox.
 */
async function sandboxRequest(required: { request: HttpRequest; callbacks: SandboxCallbacks; grant: RunGrantMetadata }): Promise<HttpResponse> {
 const prefix = '/api/agent/v1/runs/' + encodeURIComponent(required.grant.runId);
 if (matchesRoute({ request: required.request, route: 'GET /api/agent/v1/runs/:id/context' }, { path: prefix + '/context' }) && required.grant.capabilities.includes('context')) {
  const result = await required.callbacks.context({ grant: required.grant });
  return { status: result.ok ? 200 : 403, body: result };
 }
 if (matchesRoute({ request: required.request, route: 'GET /api/agent/v1/runs/:id/context/documents/:assetId' }, { path: prefix + '/context/documents/', prefix: true }) && required.grant.capabilities.includes('context')) {
  return contextDocument({ ...required, segment: required.request.path.slice((prefix + '/context/documents/').length) });
 }
 if (matchesRoute({ request: required.request, route: 'POST /api/agent/v1/runs/:id/events' }, { path: prefix + '/events' }) && required.grant.capabilities.includes('events')) {
  return sandboxEvents(required);
 }
 return { status: 403, body: { ok: false, error: { code: 'forbidden', message: 'Sandbox run capability unavailable', retryable: false } } };
}

/** Only the local agent transport uses this raw response, outside the run context JSON. */
async function contextDocument(required: { request: HttpRequest; callbacks: SandboxCallbacks; grant: RunGrantMetadata; segment: string }): Promise<HttpResponse> {
 const id = operationId(required);
 if (!id.ok) return { status: 400, body: id };
 if (!required.callbacks.document) return { status: 403, body: notImplemented({ operation: 'server.om.context.document' }) };
 const result = await required.callbacks.document({ grant: required.grant, assetId: id.value, signal: required.request.signal });
 if (!result.ok) return { status: 403, body: result };
 return { status: 200, body: Buffer.from(result.value.bytes), contentType: result.value.contentType,
  headers: { 'content-length': String(result.value.bytes.byteLength) } };
}

/** Event payload parsing stays lazy and follows exact route/capability admission. */
async function sandboxEvents(required: { request: HttpRequest; callbacks: SandboxCallbacks; grant: RunGrantMetadata }): Promise<HttpResponse> {
  const body = required.request.readBody ? await required.request.readBody({}) : { ok: true as const, value: required.request.body };
  if (!body.ok) return { status: 400, body };
  const event = parseBoundary({ schema: runEventSchema, input: body.value });
  if (!event.ok) return { status: 400, body: event };
  const result = await required.callbacks.record({ grant: required.grant, event: event.value });
  return { status: result.ok ? 200 : 409, body: result };
}
