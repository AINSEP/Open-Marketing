import { readFetchResponseText, ResponseLimitExceededError } from "@jini-ai/platform/fetch-with-timeout";
import { buildAuthorizationHeader, resolveRequestTarget } from "@jini-ai/integrations/credentialed-http";
import { z } from "zod";
import { digestSchema, idSchema, scopeSchema } from "@open-marketing/contracts";
import type { AppError, CallOptions, EffectEnvelope, Outcome, PluginCapabilityDependencies, PluginConfiguration, PluginToolsFactory } from "@open-marketing/contracts";
import { encodeHubspotCommand, hubspotApproval, hubspotDigest, hubspotEffects, invocationSchema, parseTool, toolCommand } from "./commands.js";
import type { HubspotApproval, HubspotRequest } from "./commands.js";
import type { HubspotAdapter, HubspotDependencies, HubspotInvocation, HubspotResult } from "./ports.js";

const origin = "https://api.hubapi.com";
const configurationSchema = z.strictObject({ scope: scopeSchema, connectionId: idSchema, pluginDigest: digestSchema, bindingId: idSchema });
/** Only the token is read; the host envelope also carries hooks such as requireReconnect. */
const tokenSchema = z.object({ accessToken: z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/) });
const portalSchema = z.object({ portalId: z.number().int().positive() });
const recordSchema = z.object({ id: z.string().regex(/^\d{1,20}$/), properties: z.record(z.string(), z.string().nullable()).default({}) });
const pagedSchema = z.object({ results: z.array(recordSchema).max(100), paging: z.object({ next: z.object({ after: z.string().regex(/^\d{1,20}$/) }) }).optional() });
interface Prepared { input: HubspotInvocation; request: HubspotRequest; effect: EffectEnvelope; approval: HubspotApproval }

/** Inert server adapter. Boundary failures are typed; provider error bodies and the token are never echoed.
 * @complexity O(b) time/space, input<=64KiB, response<=1MiB, one 10s request, no retries.
 */
export function createHubspotAdapter(required: HubspotDependencies): HubspotAdapter {
  const dependencies = { ...required, configuration: structuredClone(required.configuration) };
  return { async invoke(input, options) {
    const prepared = prepare({ dependencies, input }, options);
    if (!prepared.ok) return prepared;
    const result = await dispatch({ dependencies, prepared: prepared.value }, options);
    observe({ dependencies, prepared: prepared.value, result });
    return result;
  } };
}
function prepare(required: { dependencies: HubspotDependencies; input: HubspotInvocation }, optional?: CallOptions): Outcome<Prepared> {
  if (optional?.signal?.aborted) return failure({ code: "cancelled" });
  try {
    const bytes = JSON.stringify(required.input);
    if (Buffer.byteLength(bytes) > 65536) return failure({ code: "limit_exceeded" });
    const parsed = invocationSchema.safeParse(JSON.parse(bytes));
    const configuration = configurationSchema.safeParse(required.dependencies.configuration);
    if (!parsed.success || !configuration.success) return failure({ code: "invalid_input" });
    const input = parsed.data;
    if (hubspotDigest({ value: input.context.scope }) !== hubspotDigest({ value: configuration.data.scope })) return failure({ code: "forbidden" });
    const request = Object.freeze(encodeHubspotCommand({ command: input.command, now: required.dependencies.now() }));
    const effect: EffectEnvelope = { operationId: input.operationId, connectionId: configuration.data.connectionId, accountId: null,
      effects: hubspotEffects({ kind: input.command.kind }), argumentsDigest: hubspotDigest({ value: { command: input.command, request } }), moneyExposure: null, requiredLimit: null };
    return { ok: true, value: { input, request, effect, approval: hubspotApproval({ kind: input.command.kind }) } };
  } catch { return failure({ code: "invalid_input" }); }
}
/** Broker first, then the host's final checks (and card, when required) before execute. One callback use. */
async function dispatch(required: { dependencies: HubspotDependencies; prepared: Prepared }, optional?: CallOptions): Promise<Outcome<HubspotResult>> {
  const { dependencies, prepared } = required;
  let sent = false;
  try {
    const { scope: { workspaceId }, connectionId: label } = dependencies.configuration;
    const { url } = await resolveRequestTarget({
      input: { workspaceId, label, url: origin + prepared.request.path },
      resolver: { async describe(input) {
        return input.workspaceId === workspaceId && input.label === label ? { baseUrl: origin, additionalHosts: [] } : null;
      } },
    });
    const credential = await dependencies.credentials.access({ connectionId: label }, optional);
    if (!credential.ok) return failure({ code: credential.error.code });
    const token = tokenSchema.safeParse(credential.value);
    if (!token.success) return failure({ code: "unauthenticated" });
    return await dependencies.gateway.dispatch({ context: structuredClone(prepared.input.context), configuration: structuredClone(dependencies.configuration),
      command: structuredClone(prepared.input.command), request: prepared.request, effect: structuredClone(prepared.effect), approval: prepared.approval, execute: async () => {
        if (sent) return failure({ code: "conflict" });
        if (optional?.signal?.aborted) return failure({ code: "cancelled" });
        sent = true;
        return send({ dependencies, prepared, url: url.href, accessToken: token.data.accessToken }, optional);
      } }, optional);
  } catch { return failure({ code: "unavailable" }); }
}
// JINI gap: makeCredentialedRequest with JSON redaction rejects empty successes and non-JSON error responses.
async function send(required: { dependencies: HubspotDependencies; prepared: Prepared; url: string; accessToken: string }, optional?: CallOptions): Promise<Outcome<HubspotResult>> {
  const { dependencies, prepared } = required;
  try {
    const deadline = dependencies.deadline({ timeoutMs: 10000 });
    // JINI gap: this deadline port injects an AbortSignal, while createDeadlineSignal takes a cancellable wait.
    const signal = optional?.signal ? AbortSignal.any([deadline, optional.signal]) : deadline;
    if (signal.aborted) return failure({ code: "unavailable" });
    const { request } = prepared;
    const response = await dependencies.fetch(required.url, { method: request.method, redirect: "error", signal,
      headers: { Authorization: buildAuthorizationHeader({ connection: { token: required.accessToken }, schemes: [] }), "Content-Type": "application/json" },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
    if (response.status === 207 && prepared.input.command.kind === "contacts_bulk_upsert") {
      await response.body?.cancel();
      return { ok: false, error: { code: "unavailable", message: "HubSpot only completed part of the batch. Check the records before retrying.", retryable: false } };
    }
    if (!response.ok) { await response.body?.cancel(); return failure({ code: statusCode({ status: response.status }) }); }
    const body = await readBody({ response });
    signal.throwIfAborted();
    return decode({ prepared, body });
  } catch { return failure({ code: "unavailable" }); }
}
function statusCode(required: { status: number }): AppError["code"] {
  const { status } = required;
  if (status === 429) return "limit_exceeded";
  if (status === 401) return "unauthenticated";
  if (status === 403) return "forbidden";
  if (status === 400 || status === 422) return "invalid_input";
  return status === 409 ? "conflict" : "unavailable";
}
/** Do not trust Content-Length. Cap includes whitespace; empty bodies (204) read as null. */
async function readBody(required: { response: Response }): Promise<unknown> {
  if (!required.response.body) return null;
  try {
    const { text } = await readFetchResponseText({ response: required.response, maxResponseBytes: 1048576, result: "details" });
    return text ? JSON.parse(text) as unknown : null;
  } catch (error) {
    if (error instanceof ResponseLimitExceededError) return undefined;
    throw error;
  }
}
/** Validate provider records atomically; cursors only, no provider URL following. */
function decode(required: { prepared: Prepared; body: unknown }): Outcome<HubspotResult> {
  const { prepared, body } = required;
  const operationId = prepared.input.operationId;
  if (body === undefined) return failure({ code: "protocol_mismatch" });
  if (prepared.input.command.kind === "accounts_discover") return discovered({ operationId, body });
  if (prepared.input.command.kind === "contact_delete") return { ok: true, value: { operationId, status: "succeeded", records: [], nextCursor: null } };
  const many = pagedSchema.safeParse(body);
  if (many.success) return { ok: true, value: { operationId, status: "succeeded", records: many.data.results, nextCursor: many.data.paging?.next.after ?? null } };
  const one = recordSchema.safeParse(body);
  return one.success ? { ok: true, value: { operationId, status: "succeeded", records: [one.data], nextCursor: null } } : failure({ code: "protocol_mismatch" });
}
function failure(required: { code: AppError["code"] }): Outcome<never> { return { ok: false, error: { code: required.code, message: "HubSpot request " + required.code, retryable: false } }; }
function observe(required: { dependencies: HubspotDependencies; prepared: Prepared; result: Outcome<HubspotResult> }): void {
  const context = required.prepared.input.context;
  try { required.dependencies.observer.observe({ operation: "hubspot." + required.prepared.input.command.kind,
    outcome: required.result.ok ? required.result.value.status : required.result.error.code, correlationId: context.correlationId, traceId: context.traceId, runId: context.runId });
  } catch { /* Host audit remains authoritative. */ }
}

/** Host account-discovery shape: the portal ID is the account. */
function discovered(required: { operationId: string; body: unknown }): Outcome<HubspotResult> {
  const portal = portalSchema.safeParse(required.body);
  if (!portal.success) return failure({ code: "protocol_mismatch" });
  return { ok: true, value: { operationId: required.operationId, status: "succeeded", records: [], nextCursor: null, accounts: [{ accountId: String(portal.data.portalId) }], hasMore: false } };
}
/** Inert fixed tool ABI. The host owns approval cards (by declared effects), the guarded fetch and the
 * credential broker; this gateway only runs the one reviewed request. @complexity O(b), one request, no retries.
 * @example createTools({ configuration, credentials, fetch, clock, observer, wait }).invoke(call) */
export function createTools(required: PluginCapabilityDependencies): ReturnType<PluginToolsFactory> {
  return { async invoke(call, optional) {
    try {
      const parsed = parseTool({ name: call.name, input: call.input });
      if (!parsed.ok) return parsed;
      const configuration = hostConfigurationSchema.safeParse(required.configuration);
      if (!configuration.success || configuration.data.connectionId !== call.connection.connectionId) return failure({ code: "forbidden" });
      const adapter = createHubspotAdapter({ configuration: { scope: configuration.data.scope, connectionId: configuration.data.connectionId, pluginDigest: configuration.data.pluginDigest, bindingId: "host" },
        gateway: { dispatch: input => input.execute() },
        credentials: { access: (input, options) => required.credentials.access({ connectionId: input.connectionId, accountId: call.connection.accountId as PluginConfiguration["accountId"] }, options) },
        fetch: required.fetch, observer: required.observer, now: () => required.clock.now({}), deadline: input => AbortSignal.timeout(input.timeoutMs) });
      const result = await adapter.invoke({ context: call.context, operationId: call.operationId, command: toolCommand({ name: call.name, input: parsed.value }) }, optional);
      return result.ok ? { ok: true, value: publicResult({ result: result.value }) } : result;
    } catch { return failure({ code: optional?.signal?.aborted ? "cancelled" : "unavailable" }); }
  } };
}
const hostConfigurationSchema = z.looseObject({ scope: scopeSchema, connectionId: idSchema, pluginDigest: digestSchema });
function publicResult(required: { result: HubspotResult }) {
  const { accounts, hasMore, ...rest } = required.result;
  return accounts ? { accounts, hasMore } : rest;
}
