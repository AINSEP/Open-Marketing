import { createHash } from "node:crypto";
import { z } from "zod";
import { createDeadlineSignal, readFetchResponseText, ResponseLimitExceededError } from "@jini-ai/platform/fetch-with-timeout";
import type { CallContext, CallOptions, ClockPort, ObserverPort, Outcome, PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, ServiceContext } from "@open-marketing/contracts";
import { callContextSchema, metricBatchSchema, parseBoundary, parseExactIntegerJson, pluginConfigurationSchema, serviceContextSchema } from "@open-marketing/contracts";
import { failure, parse, success, id, numericId, object, text } from "./schema.ts";
import { transportBindingSchema } from "./schemas.ts";
import { metricSearchRows } from "./metrics.ts";
import type { AccountBinding, CredentialPort, GoogleTransportPort, HttpPort, HttpRequest, VendorRequest } from "./types.ts";

const dailyOperationsLimitSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(2880);
const dayMs = 86400000;
/** Largest search reply accepted, for the lead search: 10,000 rows with their answers. */
export const maxSearchPageBytes = 32 * 1048576;
const dailyLimitMessage = "daily Google Ads limit reached, resumes at ";
const maxMutateOperations = 10000;
const dataManagerScope = "https://www.googleapis.com/auth/datamanager";
const managerSchema = z.string().regex(/^[1-9][0-9]{9}$/).optional();
const credentialSchema = z.object({
  accessToken: z.string().min(1).max(4096).regex(/^[^\r\n]+$/),
  loginCustomerId: managerSchema, developerToken: z.string().regex(/^[A-Za-z0-9]{22}$/).optional(),
});
/** Fresh canonical binding for reads, halt and deployment; configuration fails before effects.
 * Tokens are resolved and validated at each request, never retained between calls. O(1).
 * @example createCallTransport({ dependencies }, { signal })
 */
export function createCallTransport(required: { dependencies: PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration> }, optional?: CallOptions) {
  const { dependencies } = required;
  const configuration = parseBoundary({ schema: pluginConfigurationSchema, input: dependencies.configuration });
  if (!configuration.ok) return configuration;
  // The linked account's own manager wins over the install-wide one.
  const manager = managerSchema.safeParse(configuration.value.settings.loginAccountId ?? configuration.value.settings.loginCustomerId);
  if (!manager.success) return failure<never>({ code: "invalid_input", message: "Invalid Google manager setting" });
  const limit = parseBoundary({ schema: dailyOperationsLimitSchema, input: configuration.value.settings.dailyOperationsLimit });
  if (!limit.ok) return limit;
  const { scope, connectionId, accountId } = configuration.value;
  const binding = { scope, connectionId, customerId: accountId };
  // JINI gap: this factory returns a reusable transport without an invocation-end disposal hook.
  const signal = AbortSignal.any([AbortSignal.timeout(30000), ...(optional?.signal ? [optional.signal] : [])]);
  const transport = createGoogleRestTransport({ binding,
    credentials: { access: async () => {
      const credential = await dependencies.credentials.access({ connectionId, accountId }, { ...optional, signal });
      if (!credential.ok) return credential;
      const developerToken = credential.value.secrets?.developerToken;
      const loginCustomerId = manager.data;
      return parseBoundary({ schema: credentialSchema, input: { accessToken: credential.value.accessToken,
        ...(developerToken === undefined ? {} : { developerToken }), ...(loginCustomerId === undefined ? {} : { loginCustomerId }) } });
    } },
    pacing: { ...dependencies, dailyOperationsLimit: limit.value },
    http: createHttpAdapter({ fetch: dependencies.fetch, pacedFetch: dependencies.pace?.fetch,
      observer: dependencies.observer, signal, retainCallerSignal: true }),
  });
  return success({ value: { binding, transport, configuration: configuration.value } });
}
/** OAuth credentials remain in the server/plugin path. Fixed Search and Data Manager
 * endpoints, per-advertiser credential lookup, no retries or legacy upload.
 * @example createGoogleRestTransport({ binding, credentials, http }) */
export function createGoogleRestTransport(required: { binding: Pick<AccountBinding, "scope" | "connectionId" | "customerId">; credentials: CredentialPort; http: HttpPort; pacing?: AdsPacing }): GoogleTransportPort {
  return { request: input => restRequest({ ...required, input }) };
}
/** Validate scoped credentials before choosing one fixed provider endpoint. */
async function restRequest(required: { binding: Pick<AccountBinding, "scope" | "connectionId" | "customerId">; credentials: CredentialPort; http: HttpPort; input: VendorRequest; pacing?: AdsPacing }): Promise<Outcome<unknown>> {
  const binding = parse<Pick<AccountBinding, "scope" | "connectionId" | "customerId">>({ schema: transportBindingSchema, input: { scope: required.binding.scope, connectionId: required.binding.connectionId, customerId: required.binding.customerId } });
  if (!binding.ok) return binding;
  const access = checkDataManagerAccess(required);
  if (!access.ok) return access;
  const manager = access.value;
  const credential = await required.credentials.access({ binding: binding.value, ...(manager ? { requiredScope: dataManagerScope, cloudProjectId: required.input.cloudProjectId } : {}) });
  if (!credential.ok) return credential;
  const checked = checkCredential({ credential: credential.value, input: required.input, manager });
  if (!checked.ok) return checked;
  const headers = credentialHeaders({ credential: credential.value, manager });
  const response = await sendRequest({ ...required, binding: binding.value, headers });
  if (!response.ok) return response;
  return classifyReply({ response: response.value, request: required.input, manager, pacing: required.pacing });
}

type AdsPacing = Pick<PluginCapabilityDependencies, "clock" | "pace"> & { dailyOperationsLimit?: number };

/** A 4xx answer to a validate-only mutate is Google refusing the plan, so nothing was created. A timeout or a quota
 * reply says nothing about the plan. */
function refusedCheck(required: { request: VendorRequest; status: number }): boolean {
  const { request, status } = required;
  return request.body.validateOnly === true && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

function classifyReply(required: { response: { status: number; body: unknown }; request: VendorRequest; manager: boolean; pacing?: AdsPacing }): Outcome<unknown> {
  const { response, request, manager, pacing } = required;
  const { method } = request;
  if (!manager && deferQuota({ response, pacing })) {
    return { ok: false, error: { code: "limit_exceeded", retryable: method === "search",
      message: method === "search" ? "Google Ads asked OM to wait before another read" : "Google Ads mutate failed; reconciliation may be required" } };
  }
  if (refusedCheck({ request, status: response.status })) return { ok: false, error: { code: "invalid_input", reason: "platform_refused", retryable: false, message: "Google Ads rejected the request during validation." } };
  // A server error or request timeout on a write does not say whether Google applied it.
  if (method === "mutate" && (response.status >= 500 || response.status === 408)) return failure({ code: "unavailable", message: "Google Ads mutate failed; reconciliation may be required" });
  if (response.status < 200 || response.status >= 300) return failure({ code: "unavailable", message: "Google request failed; reconciliation may be required" });
  return success({ value: response.body });
}

function reserveDailyOperations(required: { pacing?: AdsPacing; developerToken?: string; units: number }): Outcome<void> {
  const { pacing, developerToken, units } = required;
  if (!pacing?.pace?.reserveQuota || !developerToken) return success({ value: undefined });
  const now = pacing.clock.now({});
  const untilMs = (Math.floor(now / dayMs) + 1) * dayMs;
  const key = createHash("sha256").update(developerToken).digest("hex");
  if (pacing.pace.reserveQuota({ key, units, limit: pacing.dailyOperationsLimit ?? 2880, untilMs })) return success({ value: undefined });
  return { ok: false, error: { code: "limit_exceeded", retryable: true, retryAfterSeconds: Math.ceil((untilMs - now) / 1000),
    message: dailyLimitMessage + new Date(untilMs).toISOString() } };
}

/** Local admission refusal proves that this mutation did not reach Google. */
export function dailyQuotaRefusal(required: { outcome: Outcome<unknown> }): required is { outcome: Extract<Outcome<never>, { ok: false }> } {
  const { outcome } = required;
  return !outcome.ok && outcome.error.code === "limit_exceeded" && outcome.error.message.startsWith(dailyLimitMessage);
}

function operationCount(required: { input: VendorRequest }): Outcome<number> {
  if (required.input.method !== "mutate") return success({ value: 1 });
  const { mutateOperations } = required.input.body;
  if (!Array.isArray(mutateOperations) || mutateOperations.length === 0) return failure({ code: "invalid_input", message: "Google Ads mutate requires operations" });
  if (mutateOperations.length > maxMutateOperations) return failure({ code: "limit_exceeded", message: "Google Ads mutate exceeds the operation limit per request" });
  return success({ value: mutateOperations.length });
}
const defaultQuotaDelayMs = 60000;
const maxQuotaDelayMs = 24 * 60 * 60000;
const quotaEnvelope = z.object({ error: z.object({ status: z.string().optional(), details: z.unknown().optional() }) });
const retryInfo = z.object({ "@type": z.literal("type.googleapis.com/google.rpc.RetryInfo"), retryDelay: z.unknown() });
const quotaDetail = z.object({ quotaErrorDetails: z.object({ retryDelay: z.unknown() }).optional() });
const adsFailure = z.object({ errors: z.array(z.object({ details: quotaDetail.optional() })).max(1000) });

/** Protobuf JSON duration, including fractional seconds; invalid/negative values do not override defaults. */
function retryDuration(required: { value: unknown }): number | undefined {
  if (typeof required.value !== "string" || !/^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,9})?s$/.test(required.value)) return undefined;
  const milliseconds = Number(required.value.slice(0, -1)) * 1000;
  return Math.min(maxQuotaDelayMs, Math.ceil(milliseconds));
}
/** Decode only known detail locations, bounded by the existing 1 MiB HTTP envelope. No recursive object search. */
function quotaDelays(required: { details: unknown[] }): number[] {
  return required.details.flatMap(detail => {
    const retry = retryInfo.safeParse(detail);
    if (retry.success) return [retryDuration({ value: retry.data.retryDelay })];
    const failure = adsFailure.safeParse(detail);
    if (!failure.success) return [];
    return failure.data.errors.map(error => retryDuration({ value: error.details?.quotaErrorDetails?.retryDelay }));
  }).filter((delay): delay is number => delay !== undefined);
}
/** Google Ads quotas only: preserve Data Manager semantics and never retry mutates.
 * https://developers.google.com/google-ads/api/reference/rpc/v26/QuotaErrorDetails
 */
function deferQuota(required: { response: { status: number; body: unknown }; pacing?: AdsPacing }): boolean {
  const envelope = quotaEnvelope.safeParse(required.response.body);
  const exhausted = envelope.success && envelope.data.error.status === "RESOURCE_EXHAUSTED";
  if (required.response.status !== 429 && !exhausted) return false;
  const details = z.array(z.unknown()).max(1000).safeParse(envelope.success ? envelope.data.error.details : null);
  const delays = quotaDelays({ details: details.success ? details.data : [] });
  const delayMs = delays.length ? Math.max(...delays) : defaultQuotaDelayMs;
  if (required.pacing?.pace) required.pacing.pace.defer({ untilMs: required.pacing.clock.now({}) + delayMs });
  return true;
}
/** Submit the reviewed operations as one atomic request, including temporary-ID dependencies.
 * Ambiguous outcomes return to the caller's reconciliation path without splitting or resending.
 */
export function mutateBatch(required: Pick<VendorRequest, "context" | "operationId"> & {
  transport: GoogleTransportPort; operations: Record<string, unknown>[];
}, optional: { validateOnly?: boolean } = {}): Promise<Outcome<unknown>> {
  return required.transport.request({ method: "mutate", context: required.context, operationId: required.operationId,
    body: { mutateOperations: required.operations, partialFailure: false, ...optional } });
}

/** Google Ads compatibility headers never cross into Data Manager. O(1), no I/O. */
function credentialHeaders(required: { credential: { accessToken: string; loginCustomerId?: string; developerToken?: string }; manager: boolean }): Record<string, string> {
  const { credential, manager } = required;
  const headers: Record<string, string> = { Authorization: "Bearer " + credential.accessToken, "Content-Type": "application/json" };
  if (manager) return headers;
  if (credential.loginCustomerId) headers["login-customer-id"] = credential.loginCustomerId;
  if (credential.developerToken) headers["developer-token"] = credential.developerToken;
  return headers;
}
/** Search-only hosts remain valid; ingestion requires GET diagnostics; Google enforces the OAuth scope.
 * Returns whether this request needs Data Manager OAuth. O(1) time/space. */
function checkDataManagerAccess(required: { input: VendorRequest; http: HttpPort }): Outcome<boolean> {
  const manager = required.input.method === "ingest" || required.input.method === "request_status";
  if (!manager) return success({ value: false });
  if (!required.http.get) return failure({ code: "unavailable", message: "Data Manager requires bounded GET diagnostics" });
  return success({ value: true });
}
/** Validate tainted broker output shape; scope/project attestation is not required (canonical broker returns token/expiry only). */
function checkCredential(required: { credential: unknown; input: VendorRequest; manager: boolean }): Outcome<void> {
  const parsed = parse<{ accessToken: string; loginCustomerId?: string; scopes?: string[]; cloudProjectId?: string }>({ schema: object({ properties: {
    accessToken: { ...text, maxLength: 4096, pattern: "^[^\\r\\n]+$" }, loginCustomerId: { ...numericId, minLength: 10, maxLength: 10 },
    developerToken: { type: "string", pattern: "^[A-Za-z0-9]{22}$", minLength: 22, maxLength: 22 },
    scopes: { type: "array", items: { ...text, maxLength: 256 }, minItems: 1, maxItems: 32 }, cloudProjectId: id,
  }, optional: ["loginCustomerId", "developerToken", "scopes", "cloudProjectId"] }), input: required.credential });
  if (!parsed.ok) return parsed;
  return success({ value: undefined });
}
/** Exactly one bounded POST or diagnostic GET. URL is never selected by tools.
 * POST googleAds:search is read-only by API contract, including reconciliation;
 * mutation uses the separate googleAds:mutate endpoint. */
async function sendRequest(required: { binding: Pick<AccountBinding, "scope" | "connectionId" | "customerId">; http: HttpPort; input: VendorRequest; headers: Record<string, string>; pacing?: AdsPacing }): Promise<Outcome<{ status: number; body: unknown; requestId?: string }>> {
  const bounds = { headers: required.headers, timeoutMs: 15000, maxBytes: 1048576, context: required.input.context, operationId: required.input.operationId };
  if (required.input.method === "request_status") {
    const receipt = parse<{ requestId: string }>({ schema: object({ properties: { requestId: id } }), input: required.input.body });
    if (!receipt.ok) return receipt;
    if (!required.http.get) return failure({ code: "unavailable", message: "Data Manager diagnostics unavailable" });
    return required.http.get({ ...bounds, url: "https://datamanager.googleapis.com/v1/requestStatus:retrieve?requestId=" + encodeURIComponent(receipt.value.requestId) });
  }
  const url = endpoint({ binding: required.binding, method: required.input.method });
  const units = operationCount(required);
  if (!units.ok) return units;
  const body = JSON.stringify(required.input.body);
  if (Buffer.byteLength(body) > bounds.maxBytes) return failure({ code: "limit_exceeded", message: "Vendor request exceeds payload bound" });
  const developerToken = required.headers["developer-token"];
  const admit = developerToken && required.pacing?.pace?.reserveQuota
    ? () => reserveDailyOperations({ pacing: required.pacing, developerToken, units: units.value }) : undefined;
  return required.http.post({ ...bounds, url, body, admit, maxResponseBytes: required.input.maxResponseBytes });
}
function endpoint(required: { binding: Pick<AccountBinding, "scope" | "connectionId" | "customerId">; method: Exclude<VendorRequest["method"], "request_status"> }): string {
  switch (required.method) {
    case "search": return `https://googleads.googleapis.com/v26/customers/${required.binding.customerId}/googleAds:search`;
    case "mutate": return `https://googleads.googleapis.com/v26/customers/${required.binding.customerId}/googleAds:mutate`;
    case "ingest": return "https://datamanager.googleapis.com/v1/events:ingest";
    default: { const exhaustive: never = required.method; return exhaustive; }
  }
}
/** Inject fetch and the owning job's cancellation signal; redirects, retries and secret logging
 * are disabled. Both methods combine cancellation with 15s/1MiB ceilings and emit sanitized observations.
 * @complexity O(b), b<=1MiB time/space; one request, no polling.
 * @example createHttpAdapter({ fetch: hostFetch, observer }) */
type HttpDependencies = { fetch: typeof fetch; pacedFetch?: NonNullable<AdsPacing["pace"]>["fetch"];
  observer: ObserverPort; signal?: AbortSignal; retainCallerSignal?: boolean };
type HttpReply = { status: number; body: unknown; requestId?: string };

export const accessibleCustomersUrl = "https://googleads.googleapis.com/v26/customers:listAccessibleCustomers";

export function createHttpAdapter(required: HttpDependencies): HttpPort {
  return {
    post: input => httpRequest({ ...required, input }, { method: "POST" }),
    get: input => httpRequest({ ...required, input }, { method: "GET" }),
  };
}
/** Method-specific allowlist; fixed diagnostics path with one bounded receipt ID. */
function permittedDestination(required: { url: string; method: "POST" | "GET" }): boolean {
  if (required.method === "POST") return /^https:\/\/googleads\.googleapis\.com\/v26\/customers\/[0-9]{10}\/googleAds:(search|mutate)$/.test(required.url) || required.url === "https://datamanager.googleapis.com/v1/events:ingest";
  if (required.url === accessibleCustomersUrl) return true;
  if (!required.url.startsWith("https://datamanager.googleapis.com/v1/requestStatus:retrieve?")) return false;
  const url = new URL(required.url);
  if (url.hash || url.searchParams.size !== 1 || !url.searchParams.has("requestId")) return false;
  return parse({ schema: id, input: url.searchParams.get("requestId") }).ok;
}
/** Catch fetch/JSON failures only at the real adapter edge, preserving typed errors. */
async function httpRequest(required: HttpDependencies & { input: HttpRequest & { body?: string } }, optional: { method: "POST" | "GET" }): Promise<Outcome<HttpReply>> {
  const { input } = required;
  if (!permittedDestination({ url: input.url, method: optional.method })) return failure({ code: "forbidden", message: "HTTP destination is outside Google plugin scope" });
  const maxBytes = Math.min(input.maxBytes, 1048576);
  if (Buffer.byteLength(input.body ?? "") > maxBytes) return failure({ code: "limit_exceeded", message: "Vendor request exceeds payload bound" });
  let outcome: Outcome<HttpReply>;
  const deadline = createDeadlineSignal({ waitMs: Math.min(input.timeoutMs, 15000) }, { signal: required.signal });
  // JINI gap: disposing the HTTP deadline detaches its parent. The canonical host keeps observing caller cancellation.
  const signal = required.retainCallerSignal && required.signal ? AbortSignal.any([deadline.signal, required.signal]) : deadline.signal;
  try {
    outcome = await fetchAdmitted({ ...required, url: input.url, admit: input.admit,
      maxBytes: Math.min(input.maxResponseBytes ?? maxBytes, maxSearchPageBytes),
      init: { method: optional.method, headers: input.headers, body: input.body, redirect: "error", signal } });
  } catch { outcome = failure({ code: "unavailable", message: "Google transport outcome is unknown" }); }
  finally { deadline.dispose(); }
  observe({ observer: required.observer, input, outcome: outcome.ok ? "received" : outcome.error.code });
  return outcome;
}
async function fetchAdmitted(required: Pick<HttpDependencies, "fetch" | "pacedFetch"> & {
  url: string; init: RequestInit & { signal: AbortSignal }; admit?: HttpRequest["admit"]; maxBytes: number;
}): Promise<Outcome<HttpReply>> {
  const { url, init, admit, pacedFetch, maxBytes } = required;
  const classify = ({ response }: { response: Response }) => decodeReply({ response, url, maxBytes, signal: init.signal });
  if (!admit || !pacedFetch) {
    const admission = admit?.({});
    if (admission && !admission.ok) return admission;
    return classify({ response: await required.fetch(url, init) });
  }
  let admission: Outcome<void> | undefined;
  try {
    return await pacedFetch({ url, init, admit: () => (admission = admit({})), classify });
  } catch (error) {
    if (admission && !admission.ok) return admission;
    throw error;
  }
}

async function decodeReply(required: { response: Response; url: string; maxBytes: number; signal: AbortSignal }): Promise<Outcome<HttpReply>> {
  const { response, url, maxBytes, signal } = required;
  const body = await readBody({ response, maxBytes, signal });
  // HTTP 429 is sufficient quota evidence even when the Ads error body cannot be decoded.
  if (!body.ok && response.status === 429 && url.startsWith("https://googleads.googleapis.com/")) return success({ value: { status: 429, body: null } });
  if (!body.ok) return body;
  return success({ value: { status: response.status, body: body.value, ...requestId({ value: response.headers.get("request-id") }) } });
}

async function readBody(required: { response: Response; maxBytes: number; signal: AbortSignal }): Promise<Outcome<unknown>> {
  const { response, maxBytes, signal } = required;
  if (!response.body) return failure({ code: "invalid_input", message: "Empty Google response" });
  try {
    const { text } = await readFetchResponseText({ response, maxResponseBytes: maxBytes, signal, result: "details" });
    return parseExactIntegerJson({ text }, { numericTextKeys: ["conversions", "conversionsValue"], maxBytes });
  } catch (error) {
    if (error instanceof ResponseLimitExceededError) return failure({ code: "limit_exceeded", message: "Google response exceeds payload bound" });
    throw error;
  }
}
function requestId(required: { value: string | null }): { requestId?: string } {
  const parsed = parse<string>({ schema: id, input: required.value });
  return parsed.ok ? { requestId: parsed.value } : {};
}
function observe(required: { observer: ObserverPort; input: HttpRequest; outcome: string }): void {
  try { required.observer.observe({ operation: "google-ads.http", outcome: required.outcome, correlationId: required.input.context.correlationId, traceId: required.input.context.traceId, runId: required.input.context.runId }); }
  catch { /* Required audit is enforced by host authority; optional telemetry cannot rewrite a provider receipt. */ }
}

type ReadBinding = Pick<AccountBinding, "scope" | "connectionId" | "customerId">;
export type ReadDependencies = { binding: ReadBinding; transport: GoogleTransportPort; clock: ClockPort };
export const accountSchema = z.object({ id: z.string().regex(/^[1-9][0-9]{9}$/), currencyCode: metricBatchSchema.shape.currency, timeZone: metricBatchSchema.shape.timezone });

/** Normalize the two host context ABIs; typed failures contain no supplied values. */
export function readContext({ context }: { context: CallContext | ServiceContext }): Outcome<CallContext> {
  const service = serviceContextSchema.safeParse(context);
  if (!service.success) return parseBoundary({ schema: callContextSchema, input: context });
  const { serviceId, ...rest } = service.data;
  return parseBoundary({ schema: callContextSchema, input: { ...rest, principal: { kind: "service", serviceId } } });
}

/** Metadata is read even for empty reports. Never accept currency/timezone from install settings.
 * O(1) projection; one bounded customer search, explicit missing/foreign metadata failures.
 */
export async function readAccount(required: { dependencies: ReadDependencies; context: CallContext }, optional?: CallOptions): Promise<Outcome<z.infer<typeof accountSchema>>> {
  const response = await search({ ...required, query: "SELECT customer.id, customer.currency_code, customer.time_zone FROM customer LIMIT 2" }, optional);
  if (!response.ok) return response;
  if (!response.value.complete || response.value.rows.length !== 1) return failure({ code: "unavailable", message: "Google account metadata unavailable" });
  const account = parseBoundary({ schema: accountSchema, input: response.value.rows[0].customer });
  if (!account.ok) return account;
  if (account.value.id !== required.dependencies.binding.customerId) return failure({ code: "forbidden", message: "Foreign Google account metadata" });
  return account;
}

/** One bounded search through the existing transport, preserving cancellation and typed failures. */
export async function search(required: { dependencies: ReadDependencies; context: CallContext; query: string }, optional?: CallOptions): Promise<ReturnType<typeof metricSearchRows>> {
  const result = await requestSearch(required, optional);
  return result.ok ? metricSearchRows({ value: result.value }) : result;
}

export async function requestSearch(required: { dependencies: ReadDependencies; context: CallContext; query: string; pageToken?: string; maxResponseBytes?: number },
  optional?: CallOptions): Promise<Outcome<unknown>> {
  if (optional?.signal?.aborted) return failure({ code: "cancelled", message: "Google read cancelled" });
  const { query, pageToken, maxResponseBytes } = required;
  const result = await required.dependencies.transport.request({ method: "search", context: required.context,
    operationId: required.context.correlationId, body: { query, ...(pageToken ? { pageToken } : {}) },
    ...(maxResponseBytes ? { maxResponseBytes } : {}) });
  if (optional?.signal?.aborted) return failure({ code: "cancelled", message: "Google read cancelled" });
  return result;
}
