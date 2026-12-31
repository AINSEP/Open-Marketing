import type { Outcome, CallContext, CallOptions } from "@open-marketing/contracts";
import { callContextSchema } from "@open-marketing/contracts";
import { z } from "zod";
import { lookupSchema, referenceSchema, summarySchema } from "./rules.js";
import type { ConnectRequest, ConnectChallenge, VerifiedOAuthCallback, ConnectionSummary, RevocationReceipt, SealedSecret, KeyringConfiguration, CredentialReference, CredentialRecord } from "./types.js";

export const requireReconnectSchema = lookupSchema.extend({
  expected: z.strictObject({ pluginId: summarySchema.shape.pluginId, version: referenceSchema.shape.version }).optional(),
});

export const savedSchema = z.strictObject({ context: callContextSchema, connectionIds: z.array(lookupSchema.shape.connectionId).max(1024) });

/** Server-owned repository. Stores advance one version; revocation is terminal for an ID. */
export interface CredentialRepoPort {
  get(required: { context: CallContext; connectionId: string }, optional?: CallOptions): Promise<Outcome<ConnectionSummary | null>>;
  getSecret(required: { context: CallContext; connectionId: string }, optional?: CallOptions): Promise<Outcome<CredentialRecord | null>>;
  /** Which of these IDs have a connected record in the caller's scope, in one query. IDs only, no secrets. */
  saved(required: { context: CallContext; connectionIds: readonly string[] }, optional?: CallOptions): Promise<Outcome<string[]>>;
  store(required: { context: CallContext; reference: CredentialReference; secret: SealedSecret; pluginId: string }, optional?: CallOptions): Promise<Outcome<ConnectionSummary>>;
  revoke(required: { context: CallContext; connectionId: string }, optional?: CallOptions): Promise<Outcome<RevocationReceipt>>;
  /** Supply the plugin and opened version when recording an in-flight provider rejection. */
  requireReconnect(required: z.input<typeof requireReconnectSchema>, optional?: CallOptions): Promise<Outcome<ConnectionSummary>>;
}
/** Encryption binds owner, workspace, connection and key version using authenticated data. */
export interface SecretSealerPort {
  seal(required: { reference: CredentialReference; plaintext: string }, optional?: CallOptions): Promise<Outcome<SealedSecret>>;
  open(required: { reference: CredentialReference; secret: SealedSecret }, optional?: CallOptions): Promise<Outcome<string>>;
}
/** Key material is available only to trusted server composition. */
export interface KeyringPort {
  resolve(required: { configuration: KeyringConfiguration; version: number }, optional?: CallOptions): Promise<Outcome<Uint8Array>>;
}
/** Transaction ID identifies the new connection, sealed at version one. */
export interface OAuthClientPort {
  begin(required: { context: CallContext; request: ConnectRequest }, optional?: CallOptions): Promise<Outcome<ConnectChallenge>>;
  complete(required: { callback: VerifiedOAuthCallback }, optional?: CallOptions): Promise<Outcome<SealedSecret>>;
}
/** Locks bind scope and connection, deliberately excluding version. Share across service/broker. */
export interface CredentialLockPort {
  acquire(required: { reference: CredentialReference }, optional?: CallOptions): Promise<Outcome<{ readonly lockId: string }>>;
  release(required: { lockId: string }, optional?: CallOptions): Promise<Outcome<void>>;
}
/** Append correlated metadata only; never record callback URLs, codes or secrets. */
export interface CredentialAuditPort {
  record(required: { context: CallContext; operation: string; connectionId: string }, optional?: CallOptions): Promise<Outcome<void>>;
}
/** Host-only capability. Never expose through HTTP/MCP/studio/agent DTOs. */
export interface CredentialBrokerPort {
  use(required: { context: CallContext; reference: CredentialReference; operationId: string }, optional?: CallOptions): Promise<Outcome<SealedSecret>>;
}
/** Provider adapter owns token expiry and Jini refresh. Null means still fresh. */
export interface CredentialRefreshPort {
  refresh(required: { context: CallContext; record: CredentialRecord }, optional?: CallOptions): Promise<Outcome<SealedSecret | null>>;
}
