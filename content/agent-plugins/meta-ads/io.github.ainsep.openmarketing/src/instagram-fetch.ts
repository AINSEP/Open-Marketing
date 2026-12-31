/** Plugin-owned Graph encoding. The host wraps this dispatch with admission, halt and outbox checks. */
import { readFetchResponseText, ResponseLimitExceededError } from "@jini-ai/platform/fetch-with-timeout";
import { z } from 'zod';
import { parseBoundary, pluginConfigurationSchema } from '@open-marketing/contracts';
import type { PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, CallContext, CallOptions, Outcome } from '@open-marketing/contracts';
import type { MetaInstagramDispatch } from './ports.js';
import { failure } from './boundary.js';

/** One version for Ads reads, deployment encoding/digests and destination validation. */
export const adsGraphVersion = 'v26.0';
export const organicGraphVersion = 'v25.0';

/** Parse canonical configuration and project fresh credentials for all Graph callers.
 * No token survives a call; failures pass through to the redacting transport. O(1) setup.
 * @example createConfiguredDispatch(dependencies)
 */
export function createConfiguredDispatch(required: PluginCapabilityDependencies): Outcome<{ configuration: PluginConfiguration; dispatch: MetaInstagramDispatch }> {
  const configuration = parseBoundary({ schema: pluginConfigurationSchema, input: required.configuration });
  if (!configuration.ok) return configuration;
  const dispatch = bindDispatch({ dependencies: required, accountId: configuration.value.accountId });
  return { ok: true, value: { configuration: configuration.value, dispatch } };
}

/** Project fresh credentials for a validated account or connection-only binding.
 * Returns an inert dispatch; credential failures reach the redacting transport. O(1) time/space setup.
 */
export function bindDispatch(required: { dependencies: Pick<PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>, 'fetch' | 'credentials' | 'clock' | 'pace'>; accountId: string | null }): MetaInstagramDispatch {
  return createMetaInstagramFetchDispatch({ fetch: required.dependencies.fetch, pacing: required.dependencies, credentials: {
    async access(input, options) {
      const access = await required.dependencies.credentials.access({ connectionId: input.connectionId, accountId: required.accountId }, options);
      return access.ok ? { ok: true, value: { accessToken: access.value.accessToken, requireReconnect: access.value.requireReconnect } } : access;
    },
  } });
}

type GraphCredential = { accessToken: string; requireReconnect?(required: Record<string, never>): Promise<Outcome<void>> };
const graphCredentialSchema = z.strictObject({
  accessToken: z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/),
  requireReconnect: z.custom<NonNullable<GraphCredential["requireReconnect"]>>(value => typeof value === 'function').optional(),
});
/** Fresh per-call credential resolver; no credential is retained in the dispatch closure. */
export interface MetaInstagramFetchCredentials {
  access(required: { context: CallContext; connectionId: string; accountId: string | null }, optional?: CallOptions): Promise<Outcome<GraphCredential>>;
}

/** Create one bounded Graph request with no redirects or retries. The host must recheck authority
 * after credential lookup (its injected fetch is the final fence). Responses remain tainted until
 * invokeMetaInstagram validates them. Only bounded, credential-scrubbed Graph error fields escape.
 * @example createMetaInstagramFetchDispatch({ fetch: guardedFetch, credentials })
 * @complexity O(b) time/space, <=1 MiB response and <=64 KiB request, one <=15s fetch.
 */
export function createMetaInstagramFetchDispatch(required: { fetch: typeof fetch; credentials: MetaInstagramFetchCredentials; pacing?: GraphPacing }): MetaInstagramDispatch {
  return async (input, options) => {
    // JINI gap: the credential and fetch ports need native caller propagation after the dispatch returns.
    const signal = AbortSignal.any([AbortSignal.timeout(Math.min(input.timeoutMs, 15000)), ...(options?.signal ? [options.signal] : [])]);
    const read = input.request.method === 'GET' && input.effect.effects.join() === 'read';
    const finish = read ? readOutcome : writeOutcome;
    try {
      if (signal.aborted) return finish({ signal });
      const request = encodeRequest({ input });
      if (!request.ok) return request;
      const access = await required.credentials.access({ context: input.context, connectionId: input.connectionId, accountId: input.effect.accountId }, { signal });
      if (signal.aborted) return finish({ signal });
      if (!access.ok) return failure({ code: access.error.code, message: 'Instagram credential unavailable' });
      const credential = graphCredentialSchema.safeParse(access.value);
      if (!credential.success) return failure({ code: 'invalid_input', message: 'Instagram credential invalid' });
      const init: RequestInit & { signal: AbortSignal } = {
        method: input.request.method, headers: { Authorization: 'Bearer ' + credential.data.accessToken, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: request.value.body, redirect: 'error', signal,
      };
      const decoded = await fetchGraphResponse({ fetch: required.fetch, url: inspectedTokenUrl({ url: request.value.url, token: credential.data.accessToken }),
        init, credential: credential.data, pacing: required.pacing }, { read });
      return finish({ signal, ...decoded });
    } catch (error) { return finish({ signal, error }); }
  };
}

type GraphOutcome = { signal: AbortSignal } & ({ error?: unknown } | { response: Response; result: Outcome<unknown> });
/** Distinguish interruption, transient transport failure and invalid data while preserving Graph quotas. */
function readOutcome(required: GraphOutcome): Outcome<unknown> {
  const { signal } = required;
  const reason = signal.aborted ? signal.reason : 'error' in required ? required.error : undefined;
  if (reason instanceof DOMException && reason.name === 'TimeoutError') return { ok: false, error: { code: 'unavailable', message: 'Meta read timed out', retryable: true } };
  if (signal.aborted) return failure({ code: 'cancelled', message: 'Meta read cancelled' });
  if (!('response' in required)) return { ok: false, error: { code: 'unavailable', message: 'Meta read transport unavailable', retryable: true } };
  const { response, result } = required;
  if (result.ok || result.error.code === 'limit_exceeded') return result;
  if (response.status >= 500) return { ok: false, error: { code: 'unavailable', message: 'Meta read temporarily unavailable (HTTP ' + response.status + ')', retryable: true } };
  if (response.ok || response.status < 400) return failure({ code: 'protocol_mismatch', message: 'Invalid Meta read response' });
  return result;
}

/** Once transport starts, an interrupted write keeps its uncertain outcome. */
function writeOutcome(required: GraphOutcome): Outcome<unknown> {
  if ('result' in required) return required.result;
  if ('error' in required) return failure({ code: 'unavailable', message: 'Instagram transport outcome unavailable; reconcile writes' });
  return failure({ code: 'cancelled', message: 'Instagram request cancelled' });
}

/** Meta's debug_token names the token it inspects in its query. Only this transport can name it, and only as the
 * credential it just resolved; encodedParameters refuses a caller's. The URL goes to the injected fetch and nowhere else.
 */
function inspectedTokenUrl(required: { url: string; token: string }): string {
  const url = new URL(required.url);
  if (url.pathname !== `/${adsGraphVersion}/debug_token`) return required.url;
  url.searchParams.set('input_token', required.token);
  return url.href;
}

/** Keep endpoint/parameter encoding inside the plugin. Credentials cannot be supplied in a URL. */
function encodeRequest(required: { input: Parameters<MetaInstagramDispatch>[0] }): Outcome<{ url: string; body?: string }> {
  const { input } = required;
  const adsOrigin = `https://graph.facebook.com/${adsGraphVersion}`;
  const adsPath = input.request.endpoint.startsWith(adsOrigin) ? input.request.endpoint.slice(adsOrigin.length) : '';
  const advertisingPath = /^\/act_([1-9][0-9]{0,31})\/(campaigns|adsets|ads|adcreatives)$/.exec(adsPath);
  const audienceCreate = adsPath === `/act_${input.effect.accountId}/customaudiences` && input.request.method === 'POST'
    && input.effect.effects.join() === 'write';
  const advertising = input.request.method === 'POST' && advertisingPath !== null && advertisingPath[1] === input.effect.accountId;
  const reportingPath = /^\/act_([1-9][0-9]{0,31})(?:\/(?:insights|campaigns|ads|adsets|adspixels|customaudiences))?$/.exec(adsPath);
  const reporting = isAdsReportingRequest({ input, reportingPath, adsPath });
  const targetingSearch = input.request.method === 'GET' && adsPath === '/search' && input.effect.effects.length === 1 && input.effect.effects[0] === 'read';
  const audience = input.request.method === 'POST' && /^\/[1-9][0-9]{0,31}\/users$/.test(adsPath) && input.effect.effects.length === 1 && input.effect.effects[0] === 'write';
  const conversion = input.request.method === 'POST' && /^\/[1-9][0-9]{0,31}\/events$/.test(adsPath) && input.effect.effects.length === 1 && input.effect.effects[0] === 'conversion';
  const discovery = input.request.method === 'GET' && input.effect.accountId === null && input.effect.effects.join() === 'read' && /^\/(?:me\/adaccounts|debug_token|act_[1-9][0-9]{0,31})$/.test(adsPath);
  const leadForms = input.request.method === 'GET' && input.effect.effects.join() === 'read' && /^\/[1-9][0-9]{0,31}\/(?:leadgen_forms|leads)$/.test(adsPath);
  if (!audienceCreate && !advertising && !reporting && !leadForms && !targetingSearch && !audience && !conversion && !discovery && !/^https:\/\/graph\.facebook\.com\/v[1-9][0-9]{0,2}\.[0-9]{1,2}\/(?:me\/accounts|[1-9][0-9]*(?:\/(?:media|media_publish|content_publishing_limit|insights))?)$/.test(input.request.endpoint))
    return failure({ code: 'forbidden', message: 'Instagram destination outside plugin scope' });
  return encodedParameters({ input });
}

/** Serialize the admitted request with the same credential and size exclusions. */
function encodedParameters(required: { input: Parameters<MetaInstagramDispatch>[0] }): Outcome<{ url: string; body?: string }> {
  const { input } = required;
  const parameters = new URLSearchParams(Object.entries(input.request.parameters).map(([key, value]) => [key, String(value)]));
  if (parameters.has('access_token') || parameters.has('input_token') || parameters.toString().length > 65536) return failure({ code: 'invalid_input', message: 'Instagram parameters invalid or oversized' });
  return { ok: true, value: { url: input.request.endpoint + (input.request.method === 'GET' ? '?' + parameters : ''),
    body: input.request.method === 'POST' ? parameters.toString() : undefined } };
}

function isAdsReportingRequest(required: { input: Parameters<MetaInstagramDispatch>[0]; reportingPath: RegExpExecArray | null; adsPath: string }): boolean {
  const { input, reportingPath, adsPath } = required;
  const accountId = input.effect.accountId;
  const campaignChildren = accountId !== null && /^\/[1-9][0-9]{0,31}\/adsets$/.test(adsPath);
  return input.request.method === 'GET' && input.effect.effects.join() === 'read' && (reportingPath?.[1] === accountId || campaignChildren);
}

/** Stream counting bounds allocation even without Content-Length. Parsing does not grant authority. */
async function readResponse(required: { response: Response; limitMessage: string; signal?: AbortSignal }): Promise<Outcome<unknown>> {
  const { response, signal } = required;
  if (!response.body) return failure({ code: 'invalid_input', message: 'Empty Instagram response' });
  try {
    const { text } = await readFetchResponseText({ response, maxResponseBytes: 1048576, strictUtf8: true, result: 'details', signal });
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    if (error instanceof ResponseLimitExceededError) return failure({ code: 'limit_exceeded', message: required.limitMessage });
    throw error;
  }
}

// Header units and fields: https://developers.facebook.com/docs/graph-api/overview/rate-limiting/
const usageHeaderBytes = 8192;
const highUsage = 75;
const highDelayMs = 5 * 60000;
const throttleDelayMs = 15 * 60000;
type GraphPacing = Pick<PluginCapabilityDependencies, 'clock' | 'pace'>;
const usageNumber = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER / 60000);
const usageSchema = z.object({ call_count: usageNumber.optional(), total_cputime: usageNumber.optional(), total_time: usageNumber.optional(),
  estimated_time_to_regain_access: usageNumber.optional(), acc_id_util_pct: usageNumber.optional(), reset_time_duration: usageNumber.optional() });
type Usage = z.infer<typeof usageSchema>;

/** Parse each header independently; malformed/missing evidence never clears host pressure. O(8 KiB/header). */
function usageHeader(required: { response: Response; name: string }): Usage[] {
  const text = required.response.headers.get(required.name);
  if (!text || Buffer.byteLength(text, 'utf8') > usageHeaderBytes) return [];
  try {
    const value: unknown = JSON.parse(text);
    if (required.name === 'X-Business-Use-Case-Usage') {
      const parsed = z.record(z.string(), z.array(usageSchema)).safeParse(value);
      return parsed.success ? Object.values(parsed.data).flat() : [];
    }
    const parsed = usageSchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  } catch { /* Malformed usage data cannot establish a quota reading. */ return []; }
}

/** Combine all use cases and header types; regain is minutes, account reset is seconds. */
function graphPressure(required: { response: Response }): { delayMs: number; regainMs: number } {
  const rows = ['X-Business-Use-Case-Usage', 'X-Ad-Account-Usage', 'X-App-Usage'].flatMap(name => usageHeader({ ...required, name }));
  let highest = 0;
  let regainMs = 0;
  for (const row of rows) {
    highest = Math.max(highest, row.call_count ?? 0, row.total_cputime ?? 0, row.total_time ?? 0, row.acc_id_util_pct ?? 0);
    regainMs = Math.max(regainMs, (row.estimated_time_to_regain_access ?? 0) * 60000, (row.reset_time_duration ?? 0) * 1000);
  }
  if (highest >= highUsage) return { delayMs: Math.max(highDelayMs, regainMs), regainMs };
  return { delayMs: 0, regainMs };
}

/** Only extend the key-bound host cooldown; there is no local retry or hidden clock. */
function deferGraph(required: { pacing?: GraphPacing; delayMs: number }): void {
  if (!required.pacing?.pace || required.delayMs <= 0) return;
  required.pacing.pace.defer({ untilMs: Math.min(Number.MAX_SAFE_INTEGER, required.pacing.clock.now({}) + required.delayMs) });
}
function graphThrottle(required: { code?: number }): boolean {
  if (required.code === undefined) return false;
  return [4, 17, 32, 613].includes(required.code) || (Number.isInteger(required.code) && required.code >= 80000 && required.code <= 80014);
}

/** Decode one bounded Graph reply inside the host lane when supported. */
export async function fetchGraphResponse(required: { fetch: typeof fetch; url: string;
  init: RequestInit & { signal: AbortSignal }; credential: GraphCredential; pacing?: GraphPacing }, optional?: { read: boolean }) {
  const { url, init, credential, pacing } = required;
  const classify = async ({ response }: { response: Response }) => ({
    response, result: await graphResponse({ response, signal: init.signal, token: credential.accessToken, requireReconnect: credential.requireReconnect, pacing }, optional),
  });
  if (pacing?.pace?.fetch) return pacing.pace.fetch({ url, init, classify });
  return classify({ response: await required.fetch(url, init) });
}

/** Read pressure on every reply before decoding; creates remain single attempts, even on throttling. */
export async function graphResponse(required: { response: Response; signal?: AbortSignal; token: string; requireReconnect?: GraphCredential["requireReconnect"]; pacing?: GraphPacing }, optional?: { read: boolean }): Promise<Outcome<unknown>> {
  const { response, token } = required;
  const pressure = graphPressure({ response });
  deferGraph({ pacing: required.pacing, delayMs: pressure.delayMs });
  const limitMessage = optional?.read ? 'Meta read response exceeds 1 MiB' : 'Instagram response exceeds 1 MiB';
  const body = await readResponse({ response, limitMessage, signal: required.signal }).catch(() => failure<unknown>({ code: "invalid_input", message: "Invalid Meta response body" }));
  const error = z.object({ error: z.object({ code: z.number().optional(), error_subcode: z.number().optional(), message: z.string().optional(), error_user_title: z.string().optional(), error_user_msg: z.string().optional() }) }).safeParse(body.ok ? body.value : null);
  required.signal?.throwIfAborted();
  const graphError = error.success ? error.data.error : undefined;
  const graphLimited = graphThrottle({ code: graphError?.code });
  if (graphLimited) deferGraph({ pacing: required.pacing, delayMs: Math.max(pressure.delayMs, pressure.regainMs || throttleDelayMs) });
  const throttled = response.status === 429 || graphLimited;
  const clientError = response.status >= 400 && response.status < 500;
  if (clientError || throttled) return graphRejection({ status: response.status, token, requireReconnect: required.requireReconnect, error: graphError, throttled, clientError }, optional);
  if (response.ok) return body;
  return failure({ code: "unavailable", message: "Meta outcome unknown" });
}
/** A read says whether the sign-in or the access was refused, so the person can be told which. */
function readRefusal(required: { status: number; code?: number }): 'unauthenticated' | 'forbidden' | 'invalid_input' {
  const { status, code = 0 } = required;
  if (status === 401 || code === 190) return 'unauthenticated';
  return status === 403 || code === 10 || (code >= 200 && code <= 299) ? 'forbidden' : 'invalid_input';
}
/** Keep reads retryable on throttling, ask for reconnect on an expired token, and preserve sanitized write refusal diagnostics. */
async function graphRejection(required: { status: number; token: string; requireReconnect?: GraphCredential["requireReconnect"]; throttled: boolean; clientError: boolean; error?: { code?: number; error_subcode?: number; message?: string; error_user_title?: string; error_user_msg?: string } }, optional?: { read: boolean }): Promise<Outcome<never>> {
  const { status, token, error } = required;
  if (required.throttled && optional?.read) return { ok: false, error: { code: 'limit_exceeded', message: 'Meta throttled this read. Wait before retrying.', retryable: true } };
  if (!required.clientError) return failure({ code: 'limit_exceeded', message: 'Meta asked OM to wait before another request' });
  const code = required.throttled ? 'limit_exceeded' : optional?.read ? readRefusal({ status, code: error?.code }) : 'invalid_input';
  const expired = error?.code === 190 && error.error_subcode === 463;
  if (expired) await required.requireReconnect?.({}).catch(() => /* A failed reconnect notice cannot change the expired session result. */ undefined);
  const message = error ? [error.message, error.error_user_title, error.error_user_msg].filter(Boolean).join(" - ") : "Meta request rejected";
  const vendorError = { httpStatus: status, code: error?.code, subcode: error?.error_subcode,
    message: expired ? "Reconnect Meta using the secure connection card"
      : message.split(token).join("[redacted]").replace(/Bearer\s+\S+|(?:access|input)_token=[^\s&]+/gi, "[redacted]").replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 300) };
  return failure({ code, message: JSON.stringify({ vendorError }) });
}
