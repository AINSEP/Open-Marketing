import type { CallContext, CallOptions, ClockPort, Outcome, ObserverPort } from "@open-marketing/contracts";
import type { CredentialRepoPort, SecretSealerPort, KeyringPort, OAuthClientPort, CredentialLockPort, CredentialAuditPort } from "./ports.js";
import type { BrowserOAuthCallback, ConnectChallenge, ConnectRequest, ConnectStatus, ConnectionSummary, CredentialService, CredentialReference, SealedSecret, VerifiedOAuthCallback } from "./types.js";
import { withCredentialLock } from "./locks.js";
import { boundary, browserCallbackSchema, callbackSchema, challengeSchema, connectSchema, failure, lookupSchema, revocationSchema, sameScope, secretSchema, statusSchema, summarySchema } from "./rules.js";

interface PendingConnection { context: CallContext; request: ConnectRequest; challenge: ConnectChallenge; consumed?: boolean }
interface ServiceDependencies {
  repo: CredentialRepoPort; sealer: SecretSealerPort; keyring: KeyringPort;
  oauth: OAuthClientPort; clock: ClockPort; locks: CredentialLockPort; audit: CredentialAuditPort;
  challengeRules?: (required: { pluginId: string }) => OAuthChallengeRules | undefined;
}

/** Trusted host configuration, keyed by plugin ID at both lifecycle layers; never callback input.
 * Missing rules retain S256 and response_type=code. Only these two extra public fields are supported.
 * @example new Map([["plugin", { usesPkce: false, responseType: "omitted", additionalParameters: ["app_id"] }]])
 */
export interface OAuthChallengeRules {
  readonly usesPkce: boolean;
  readonly responseType: "code" | "omitted";
  readonly additionalParameters?: readonly ("app_id" | "config_id")[];
}

/** Inert server lifecycle factory. Bound transactions expire and are consumed before exchange.
 * Consumed entries remain pending until exchange/storage settles; replay cannot remove them.
 * A reconnect uses a new connection ID; revoked IDs are never resurrected.
 * @complexity O(pending transactions) on begin/browser completion, O(1) on status/revocation; cap 256.
 * @example service.completeConnect({ callback: { state, code, redirectUri } })
 */
export function createCredentialService(required: ServiceDependencies, optional?: { observer?: ObserverPort }): CredentialService {
  const pending = new Map<string, PendingConnection>();
  let inFlight = 0;
  return {
    async beginConnect(input, options) {
      return boundary({ run: async () => {
        if (!connectSchema.safeParse(input).success) return failure({ code: "invalid_input" });
        if (!isOwner({ context: input.context })) return failure({ code: "forbidden" });
        expirePending({ pending, now: required.clock.now({}) });
        if (pending.size + inFlight >= 256) return failure({ code: "limit_exceeded" });
        inFlight++;
        try {
          return await beginConnection({ dependencies: required, pending, input, observer: optional?.observer }, options);
        } finally { inFlight--; }
      } }, options);
    },
    async completeConnect(input, options) {
      return boundary({ run: async () => {
        const parsed = callbackSchema.or(browserCallbackSchema).safeParse(input.callback);
        if (!parsed.success) return failure({ code: "invalid_input" });
        const entry = findPending({ pending, callback: parsed.data });
        if (!entry || entry.consumed) return failure({ code: "expired" });
        // Preserve the internal transaction-ID API's consume-on-attempt semantics.
        entry.consumed = "transactionId" in parsed.data;
        const callback = { ...parsed.data, transactionId: entry.challenge.transactionId };
        try {
          if (entry.challenge.expiresAt <= required.clock.now({})) return failure({ code: "expired" });
          if (!matchesCallback({ entry, callback })) return failure({ code: "forbidden" });
          entry.consumed = true;
          return await completeConnection({ dependencies: required, entry, callback }, options);
        } finally {
          if (entry.consumed) pending.delete(callback.transactionId);
        }
      } }, options);
    },
    async connectStatus(input, options) {
      return boundary({ run: async () => {
        if (!statusSchema.safeParse(input).success) return failure({ code: "invalid_input" });
        if (!isOwner({ context: input.context })) return failure({ code: "forbidden" });
        const snapshot = structuredClone(input);
        const entry = pending.get(snapshot.transactionId);
        if (entry && sameScope({ left: entry.context.scope, right: snapshot.context.scope }) && (entry.consumed || entry.challenge.expiresAt > required.clock.now({}))) return { ok: true, value: { status: "pending" as const } };
        return savedStatus({ repo: required.repo, input: snapshot }, options);
      } }, options);
    },
    async revoke(input, options) {
      return boundary({ run: async () => {
        if (!lookupSchema.safeParse(input).success) return failure({ code: "invalid_input" });
        if (!isOwner({ context: input.context })) return failure({ code: "forbidden" });
        const snapshot = structuredClone(input);
        const reference = { scope: snapshot.context.scope, connectionId: snapshot.connectionId, version: 1 };
        return withCredentialLock({ locks: required.locks, reference, run: () => revokeConnection({ dependencies: required, input: snapshot }, options) }, options);
      } }, options);
    },
  };
}

/** Opaque browser state resolves only against the existing bounded collection. @complexity O(pending), cap 256. */
function findPending(required: { pending: Map<string, PendingConnection>; callback: VerifiedOAuthCallback | BrowserOAuthCallback }): PendingConnection | undefined {
  if ("transactionId" in required.callback) return required.pending.get(required.callback.transactionId);
  const matches = Array.from(required.pending.values()).filter(entry => new URL(entry.challenge.authorizationUrl).searchParams.get("state") === required.callback.state);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Scoped lookup returns only validated public summaries, including reconnect/revoked status. @complexity O(1) repository calls. */
async function savedStatus(required: { repo: CredentialRepoPort; input: { context: CallContext; transactionId: string } }, optional?: CallOptions): Promise<Outcome<ConnectStatus>> {
  const loaded = await required.repo.get({ context: required.input.context, connectionId: required.input.transactionId }, optional);
  if (!loaded.ok) return loaded;
  if (!loaded.value) return { ok: true, value: { status: "expired" } };
  const parsed = summarySchema.safeParse(loaded.value);
  if (!parsed.success) return failure({ code: "protocol_mismatch" });
  if (!sameScope({ left: parsed.data.scope, right: required.input.context.scope }) || parsed.data.connectionId !== required.input.transactionId) return failure({ code: "protocol_mismatch" });
  return { ok: true, value: { status: "complete", connection: parsed.data } };
}

/** Authenticated owner/scope agreement; agent principals cannot connect/revoke. @complexity O(1). */
function isOwner(required: { context: CallContext }): boolean {
  return required.context.principal.kind === "owner" && required.context.principal.ownerId === required.context.scope.ownerId;
}
/** Bounded expiry scan preserves callbacks awaiting settlement. @complexity O(pending count), at most 256. */
function expirePending(required: { pending: Map<string, PendingConnection>; now: number }): void {
  for (const [id, entry] of required.pending) {
    if (!entry.consumed && entry.challenge.expiresAt <= required.now) required.pending.delete(id);
  }
}
/** Require HTTPS, exact redirect/state and trusted protocol rules; default to S256.
 * Pure validation returns false for tainted challenges; no effects. @complexity O(URL length), <=8192 chars.
 */
export function validChallenge(required: { challenge: ConnectChallenge; now: number; redirectUri: string; rules?: OAuthChallengeRules }): boolean {
  if (!challengeSchema.safeParse(required.challenge).success) return false;
  if (required.challenge.expiresAt <= required.now || required.challenge.expiresAt > required.now + 600000) return false;
  const url = new URL(required.challenge.authorizationUrl);
  const query = url.searchParams;
  return validAuthorizationParameters({ url, rules: required.rules }) && url.protocol === "https:" && !url.username && !url.password && !url.hash
    && validPkce({ query, rules: required.rules })
    && /^[A-Za-z0-9_-]{32,256}$/.test(query.get("state") ?? "")
    && query.get("redirect_uri") === required.redirectUri;
}
/** Non-PKCE providers must omit both fields; partial/fabricated PKCE is never accepted. @complexity O(1). */
function validPkce(required: { query: URLSearchParams; rules?: OAuthChallengeRules }): boolean {
  if (required.rules?.usesPkce === false) return !required.query.has("code_challenge") && !required.query.has("code_challenge_method");
  return required.query.get("code_challenge_method") === "S256" && /^[A-Za-z0-9_-]{43}$/.test(required.query.get("code_challenge") ?? "");
}
/** Compare exact registered redirect and opaque state, before provider exchange. @complexity O(URL length). */
function matchesCallback(required: { entry: PendingConnection; callback: VerifiedOAuthCallback }): boolean {
  const state = new URL(required.entry.challenge.authorizationUrl).searchParams.get("state");
  return state === required.callback.state && required.entry.request.returnUri === required.callback.redirectUri;
}
/** Lock through sealed validation, audit and storage; failed exchange never reports connected. @complexity O(1) repository operations. */
async function completeConnection(required: { dependencies: ServiceDependencies; entry: PendingConnection; callback: VerifiedOAuthCallback }, optional?: CallOptions): Promise<Outcome<ConnectionSummary>> {
  const reference: CredentialReference = { scope: required.entry.context.scope, connectionId: required.callback.transactionId, version: 1 };
  return withCredentialLock({ locks: required.dependencies.locks, reference, run: async () => {
    const secret = await required.dependencies.oauth.complete({ callback: required.callback }, optional);
    if (!secret.ok && secret.error.code === "expired") return secret;
    if (required.callback.error !== undefined) return failure({ code: "unauthenticated" });
    if (!secret.ok) return secret;
    return persistConnection({ dependencies: required.dependencies, entry: required.entry, reference, secret: secret.value }, optional);
  } }, optional);
}
/** Authenticate provider ciphertext before repository write; audit includes no payload. @complexity O(ciphertext length). */
async function persistConnection(required: { dependencies: ServiceDependencies; entry: PendingConnection; reference: CredentialReference; secret: SealedSecret }, optional?: CallOptions): Promise<Outcome<ConnectionSummary>> {
  if (!secretSchema.safeParse(required.secret).success) return failure({ code: "protocol_mismatch" });
  const opened = await required.dependencies.sealer.open({ reference: required.reference, secret: required.secret }, optional);
  if (!opened.ok) return opened;
  const context = required.entry.context;
  const recorded = await required.dependencies.audit.record({ context, connectionId: required.reference.connectionId, operation: "credentials.connect" }, optional);
  if (!recorded.ok) return recorded;
  const stored = await required.dependencies.repo.store({ context, reference: required.reference, secret: required.secret, pluginId: required.entry.request.pluginId }, optional);
  if (!stored.ok) return stored;
  return validateStoredSummary({ summary: stored.value, entry: required.entry });
}
/** Observer receives only fixed metadata; telemetry failure cannot affect lifecycle. @complexity O(1). */
function observe(required: { observer?: ObserverPort; context: CallContext; operation: string }): void {
  try {
    required.observer?.observe({ operation: required.operation, outcome: "succeeded", correlationId: required.context.correlationId, traceId: required.context.traceId, runId: required.context.runId });
  } catch { /* Telemetry is non-authoritative. */ }
}

/** Reserve capacity before awaited authorization; bind a detached owner/request snapshot. @complexity O(1) plus provider work. */
async function beginConnection(required: { dependencies: ServiceDependencies; pending: Map<string, PendingConnection>; input: { context: CallContext; request: ConnectRequest }; observer?: ObserverPort }, optional?: CallOptions): Promise<Outcome<ConnectChallenge>> {
  const input = structuredClone(required.input);
  const rules = structuredClone(required.dependencies.challengeRules?.({ pluginId: input.request.pluginId }));
  const begun = await required.dependencies.oauth.begin(input, optional);
  if (!begun.ok) return begun;
  if (!validChallenge({ challenge: begun.value, now: required.dependencies.clock.now({}), redirectUri: input.request.returnUri, rules })) return failure({ code: "protocol_mismatch" });
  if (required.pending.has(begun.value.transactionId)) return failure({ code: "conflict" });
  required.pending.set(begun.value.transactionId, structuredClone({ ...input, challenge: begun.value }));
  observe({ observer: required.observer, context: input.context, operation: "credentials.beginConnect" });
  return begun;
}

/** Only known authorization fields reach public challenge DTOs; reject duplicates and secret fields. @complexity O(query fields), bounded URL length. */
function validAuthorizationParameters(required: { url: URL; rules?: OAuthChallengeRules }): boolean {
  const allowed = new Set(["client_id", "redirect_uri", "response_type", "scope", "state", "code_challenge", "code_challenge_method", "resource", "prompt", "access_type", "token_access_type"]);
  for (const field of required.rules?.additionalParameters ?? []) {
    if (field === "app_id" || field === "config_id") allowed.add(field);
  }
  const accessType = required.url.searchParams.get("token_access_type");
  if (accessType !== null && accessType !== "offline") return false;
  const keys = Array.from(required.url.searchParams.keys());
  const responseType = required.rules?.responseType === "omitted" ? null : "code";
  return keys.length === new Set(keys).size && keys.every(key => allowed.has(key)) && required.url.searchParams.get("response_type") === responseType;
}

/** Public result validation forbids plaintext additions even from a replacement repository. @complexity O(summary length). */
function validateStoredSummary(required: { summary: ConnectionSummary; entry: PendingConnection }): Outcome<ConnectionSummary> {
  if (!summarySchema.safeParse(required.summary).success) return failure({ code: "protocol_mismatch" });
  if (!sameScope({ left: required.summary.scope, right: required.entry.context.scope })) return failure({ code: "protocol_mismatch" });
  if (required.summary.connectionId !== required.entry.challenge.transactionId || required.summary.pluginId !== required.entry.request.pluginId || required.summary.status !== "connected") return failure({ code: "protocol_mismatch" });
  return { ok: true, value: structuredClone(required.summary) };
}

/** Revoke locally before recording receipt metadata; audit failure does not restore authority. @complexity O(1) writes. */
async function revokeConnection(required: { dependencies: ServiceDependencies; input: { context: CallContext; connectionId: string } }, optional?: CallOptions): Promise<Outcome<import("./types.js").RevocationReceipt>> {
  const revoked = await required.dependencies.repo.revoke(required.input, optional);
  if (!revoked.ok) return revoked;
  if (!revocationSchema.safeParse(revoked.value).success || revoked.value.connectionId !== required.input.connectionId) return failure({ code: "protocol_mismatch" });
  const recorded = await required.dependencies.audit.record({ ...required.input, operation: "credentials.revoked" });
  if (!recorded.ok) return recorded;
  return revoked;
}
