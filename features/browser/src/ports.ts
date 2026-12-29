import type { BrowserDriver, CallContext, CallOptions, Outcome } from "@open-marketing/contracts";
import type { BrowserSettings } from "./schemas.js";

/** Resolves an enabled backend plugin's driver at call time. Disabling a plugin disposes its driver; no registry here.
 * @example backends.resolve({ context, backendId: "browser-playwright" }) */
export interface BrowserBackendsPort {
  resolve(required: { context: CallContext; backendId: string }, optional?: CallOptions): Promise<Outcome<BrowserDriver>>;
}

/** The persisted `browser` owner setting (server adapter over om_owner_settings).
 * @example settings.set({ context, value: { ...current, stopped: true } }) */
export interface BrowserSettingsPort {
  get(required: { context: CallContext }, optional?: CallOptions): Promise<Outcome<BrowserSettings>>;
  set(required: { context: CallContext; value: BrowserSettings }, optional?: CallOptions): Promise<Outcome<void>>;
}

/** Append-only evidence: a digest and opaque references only, never typed text, values or paths.
 * An `intent` failure blocks the action (fail closed). */
export interface BrowserAuditPort {
  record(required: { context: CallContext; operationId: string; phase: "intent" | "outcome"; digest: string; references: readonly string[] }, optional?: CallOptions): Promise<Outcome<void>>;
}

/** Screenshots land in the media library; uploads resolve media IDs to host paths. */
export interface BrowserFilesPort {
  save(required: { context: CallContext; name: string; mime: string; bytes: Uint8Array }, optional?: CallOptions): Promise<Outcome<{ mediaId: string }>>;
  localPath(required: { context: CallContext; mediaId: string }, optional?: CallOptions): Promise<Outcome<BrowserUploadFile>>;
}

export type BrowserUploadFile = { path: string; release(required: Record<string, never>): Promise<void> };

/** Stable digest of a JSON-like value for audit records (e.g. sha256 of canonical JSON). */
export type BrowserDigest = (required: { value: unknown }) => string;
