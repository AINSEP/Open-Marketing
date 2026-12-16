import type { CallContext, CallOptions, EffectEnvelope, ObserverPort, Outcome, Scope } from "@open-marketing/contracts";
import type { HubspotApproval, HubspotCommand, HubspotRequest } from "./commands.js";

/** Server binding only; never assistant arguments or a credential-bearing config. */
export interface HubspotConfiguration { readonly scope: Scope; readonly connectionId: string; readonly pluginDigest: string; readonly bindingId: string }
/** Server broker enforces scope, active connection and private-app token custody. */
export interface HubspotCredentialPort { access(required: { connectionId: string }, optional?: CallOptions): Promise<Outcome<{ accessToken: string }>> }
/** One validated CRM record. Properties are provider text; unknown keys are dropped at the boundary. */
export interface HubspotRecord { readonly id: string; readonly properties: Readonly<Record<string, string | null>> }
/** Validated provider observation only. `unknown` means the write may have landed: reconcile, never resend. */
export interface HubspotResult { readonly operationId: string; readonly status: "succeeded"; readonly records: readonly HubspotRecord[]; readonly nextCursor: string | null;
  /** Only account discovery fills these; the host reads them as the connection's portal. */
  readonly accounts?: readonly { accountId: string }[]; readonly hasMore?: boolean }
/** Server dispatch barrier. `approval: "card"` demands the exact approval card before `execute` runs.
 * Absent host binding stays unavailable; this plugin ships no production gateway.
 */
export interface HubspotGatewayPort {
  dispatch(required: { context: CallContext; configuration: HubspotConfiguration; command: HubspotCommand; request: HubspotRequest; effect: EffectEnvelope;
    approval: HubspotApproval; execute: () => Promise<Outcome<HubspotResult>> }, optional?: CallOptions): Promise<Outcome<HubspotResult>>;
}
export interface HubspotInvocation { readonly context: CallContext; readonly operationId: string; readonly command: HubspotCommand }
/** Inert until invoked; one request per invocation, no retries or private stores. */
export interface HubspotAdapter { invoke(required: HubspotInvocation, optional?: CallOptions): Promise<Outcome<HubspotResult>> }
/** Server composition supplies every effect dependency; fetch retains its foreign platform ABI. */
export interface HubspotDependencies { readonly configuration: HubspotConfiguration; readonly gateway: HubspotGatewayPort;
  readonly credentials: HubspotCredentialPort; readonly fetch: typeof fetch; readonly observer: ObserverPort;
  /** Host-owned clock for note timestamps. */
  readonly now: () => number;
  /** Host-owned timing: abort after timeoutMs, covering fetch and its body. */
  readonly deadline: (required: { timeoutMs: number }) => AbortSignal }
