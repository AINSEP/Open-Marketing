import { z } from "zod";
import { digestSchema, idSchema, scopeSchema } from "@open-marketing/contracts";
import type { AppError, CallOptions, EffectEnvelope, Outcome } from "@open-marketing/contracts";
import { encodeHubspotCommand, hubspotApproval, hubspotDigest, hubspotEffects, invocationSchema } from "./commands.js";
import type { HubspotApproval, HubspotRequest } from "./commands.js";
import type { HubspotAdapter, HubspotDependencies, HubspotInvocation, HubspotResult } from "./ports.js";

const origin = "https://api.hubapi.com";
const configurationSchema = z.strictObject({ scope: scopeSchema, connectionId: idSchema, pluginDigest: digestSchema, bindingId: idSchema });
const tokenSchema = z.strictObject({ accessToken: z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/) });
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
    const credential = await dependencies.credentials.access({ connectionId: dependencies.configuration.connectionId }, optional);
    if (!credential.ok) return failure({ code: credential.error.code });
    const token = tokenSchema.safeParse(credential.value);
    if (!token.success) return failure({ code: "unauthenticated" });
    return await dependencies.gateway.dispatch({ context: structuredClone(prepared.input.context), configuration: structuredClone(dependencies.configuration),
      command: structuredClone(prepared.input.command), request: prepared.request, effect: structuredClone(prepared.effect), approval: prepared.approval, execute: async () => {
        if (sent) return failure({ code: "conflict" });
        if (optional?.signal?.aborted) return failure({ code: "cancelled" });
        sent = true;
        return send({ dependencies, prepared, accessToken: token.data.accessToken }, optional);
      } }, optional);
  } catch { return failure({ code: "unavailable" }); }
}
async function send(required: { dependencies: HubspotDependencies; prepared: Prepared; accessToken: string }, optional?: CallOptions): Promise<Outcome<HubspotResult>> {
  const { dependencies, prepared } = required;
  try {
    const deadline = dependencies.deadline({ timeoutMs: 10000 });
    const signal = optional?.signal ? AbortSignal.any([deadline, optional.signal]) : deadline;
    if (signal.aborted) return failure({ code: "unavailable" });
    const { request } = prepared;
    const response = await dependencies.fetch(origin + request.path, { method: request.method, redirect: "error", signal,
      headers: { Authorization: "Bearer " + required.accessToken, "Content-Type": "application/json" },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
    if (!response.ok) { await response.body?.cancel(); return failure({ code: statusCode({ status: response.status }) }); }
    return decode({ prepared, body: await readBody({ response }) });
  } catch { return failure({ code: "unavailable" }); }
}
function statusCode(required: { status: number }): AppError["code"] {
  const { status } = required;
  if (status === 401) return "unauthenticated";
  if (status === 403) return "forbidden";
  if (status === 400 || status === 422) return "invalid_input";
  return status === 409 ? "conflict" : "unavailable";
}
/** Do not trust Content-Length. Cap includes whitespace; empty bodies (204) read as null. */
async function readBody(required: { response: Response }): Promise<unknown> {
  if (!required.response.body) return null;
  const reader = required.response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 1048576) { await reader.cancel(); return undefined; }
      chunks.push(chunk.value);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    return text.length === 0 ? null : JSON.parse(text) as unknown;
  } finally { reader.releaseLock(); }
}
/** Validate provider records atomically; cursors only, no provider URL following. */
function decode(required: { prepared: Prepared; body: unknown }): Outcome<HubspotResult> {
  const { prepared, body } = required;
  const operationId = prepared.input.operationId;
  if (body === undefined) return failure({ code: "protocol_mismatch" });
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
