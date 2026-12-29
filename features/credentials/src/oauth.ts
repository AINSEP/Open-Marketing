import { secureEqualsForOwnerBinding, type PendingAuthorizationStore } from "@jini-ai/oauth";
import type { CallContext, CallOptions, ClockPort, IdPort, Outcome } from "@open-marketing/contracts";
import type { OAuthClientPort } from "./ports.js";
import type { ConnectRequest, CredentialReference, SealedSecret, VerifiedOAuthCallback } from "./types.js";
import { boundary, callbackSchema, connectSchema, failure, scopeKey, secretSchema } from "./rules.js";
import { validChallenge } from "./service.js";
import type { OAuthChallengeRules } from "./service.js";

/** Host implements these bindings using published Jini exports. PKCE and provider HTTP remain
 * in that adapter/plugin, with guarded egress, deadlines and encrypted pending PKCE storage.
 */
export interface OAuthHostBindings {
  authorize(required: { context: CallContext; request: ConnectRequest; reference: CredentialReference }, optional?: CallOptions): Promise<Outcome<{ authorizationUrl: string; expiresAt: number }>>;
  exchange(required: { context: CallContext; request: ConnectRequest; reference: CredentialReference; callback: VerifiedOAuthCallback }, optional?: CallOptions): Promise<Outcome<SealedSecret>>;
}
interface PendingOAuth {
  context: CallContext; request: ConnectRequest; reference: CredentialReference; state: string; expiresAt: number;
  exchange: OAuthHostBindings["exchange"];
}
/** The host can retain the bound entries alongside Jini's pending verifier store across client rebuilds. */
export interface OAuthPendingConnections {
  entries: Map<string, PendingOAuth>;
  inFlight: number;
}

/** Bound OAuth lifecycle adapter. Validates exact redirects, trusted challenge rules, state, expiry and one-shot use.
 * In-memory OM bindings deliberately expire on server restart. Injected Jini binding owns PKCE.
 * Rebuilt Jini clients can share the same owner-bound entries and verifier store.
 * @complexity O(pending count) on begin, O(1) completion; cap includes in-flight authorizations.
 */
export function createBoundOAuthClient(required: {
  bindings: OAuthHostBindings; clock: ClockPort; ids: IdPort;
  allowedReturnUris: readonly string[]; allowedAuthorizationOrigins: readonly string[];
  maxPending?: number;
  challengeRules?: ReadonlyMap<string, OAuthChallengeRules>;
  pending?: PendingAuthorizationStore & { readonly boundConnections?: OAuthPendingConnections };
}): OAuthClientPort {
  const dependencies = { ...required, challengeRules: new Map(Array.from(required.challengeRules ?? [], ([id, rules]) => [id, structuredClone(rules)])) };
  const connections = required.pending?.boundConnections ?? { entries: new Map<string, PendingOAuth>(), inFlight: 0 };
  const pending = connections.entries;
  return {
    async begin(input, options) {
      return boundary({ run: async () => {
        if (!connectSchema.safeParse(input).success) return failure({ code: "invalid_input" });
        if (!Number.isSafeInteger(required.maxPending ?? 256) || (required.maxPending ?? 256) < 1 || (required.maxPending ?? 256) > 256) return failure({ code: "invalid_input" });
        if (!required.allowedReturnUris.includes(input.request.returnUri)) return failure({ code: "forbidden" });
        prune({ pending, now: required.clock.now({}) });
        if (pending.size + connections.inFlight >= (required.maxPending ?? 256)) return failure({ code: "limit_exceeded" });
        connections.inFlight++;
        try {
          return await authorize({ dependencies, pending, input }, options);
        } finally { connections.inFlight--; }
      } }, options);
    },
    async complete(input, options) {
      return boundary({ run: async () => {
        const parsed = callbackSchema.safeParse(input.callback);
        if (!parsed.success) return failure({ code: "invalid_input" });
        input = { callback: parsed.data };
        const entry = pending.get(input.callback.transactionId);
        if (!entry) return failure({ code: "expired" });
        pending.delete(input.callback.transactionId);
        if (entry.expiresAt <= required.clock.now({})) return failure({ code: "expired" });
        if (!secureEqualsForOwnerBinding({ a: entry.state, b: input.callback.state }) || entry.request.returnUri !== input.callback.redirectUri) return failure({ code: "forbidden" });
        const exchanged = await entry.exchange({ context: entry.context, request: entry.request, reference: entry.reference, callback: input.callback }, options);
        if (!exchanged.ok && exchanged.error.code === "expired") {
          await required.pending?.take({ state: entry.state, ownerKey: scopeKey(entry.reference) }).catch(() => { /* The callback already expired. Verifier expiry still bounds this best-effort cleanup. */ return undefined; });
          return exchanged;
        }
        if (input.callback.error !== undefined) return failure({ code: "unauthenticated" });
        if (!exchanged.ok) return exchanged;
        if (!secretSchema.safeParse(exchanged.value).success) return failure({ code: "protocol_mismatch" });
        return exchanged;
      } }, options);
    },
  };
}
/** Persist OM binding only after the host supplies an admitted challenge. @complexity O(URL length). */
async function authorize(required: {
  dependencies: Parameters<typeof createBoundOAuthClient>[0]; pending: Map<string, PendingOAuth>;
  input: { context: CallContext; request: ConnectRequest };
}, optional?: CallOptions): Promise<Outcome<import("./types.js").ConnectChallenge>> {
  const input = structuredClone(required.input);
  const transactionId = required.dependencies.ids.next({});
  const reference = { scope: input.context.scope, connectionId: transactionId, version: 1 };
  const result = await required.dependencies.bindings.authorize({ ...input, reference }, optional);
  if (!result.ok) return result;
  const challenge = { transactionId, ...result.value };
  if (!validChallenge({ challenge, now: required.dependencies.clock.now({}), redirectUri: input.request.returnUri, rules: required.dependencies.challengeRules?.get(input.request.pluginId) })) return failure({ code: "protocol_mismatch" });
  const url = new URL(challenge.authorizationUrl);
  if (!required.dependencies.allowedAuthorizationOrigins.includes(url.origin)) return failure({ code: "forbidden" });
  if (required.pending.has(transactionId)) return failure({ code: "conflict" });
  required.pending.set(transactionId, { ...input, reference, state: url.searchParams.get("state")!, expiresAt: challenge.expiresAt,
    exchange: required.dependencies.bindings.exchange.bind(required.dependencies.bindings) });
  return { ok: true, value: challenge };
}
/** Bounded expiry cleanup; no timers. @complexity O(pending count). */
function prune(required: { pending: Map<string, PendingOAuth>; now: number }): void {
  for (const [id, entry] of required.pending) {
    if (entry.expiresAt <= required.now) required.pending.delete(id);
  }
}
