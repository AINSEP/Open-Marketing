import type { Outcome } from "@open-marketing/contracts";

/** The host's raw CDP relay (OM server `openCdpRelay` host port, backed by the desktop app's in-process debugger).
 * Structural copy of the server's shape: plugins never import app code. Replies and events arrive synchronously and in order. */
export type CdpRelayCommand = { t: "cmd"; tabId: number; method: string; params?: object; sessionId?: string }
  | { t: "open"; url?: string } | { t: "close"; tabId: number } | { t: "focus"; tabId: number };
export type CdpRelayEvent = { t: "tab"; tabId: number; opener?: number } | { t: "cdp"; tabId: number; method: string; params?: object; sessionId?: string }
  | { t: "gone"; tabId: number; reason?: string } | { t: "download"; tabId?: number; name: string; path: string; bytes: number; state: string }
  | { t: "closed"; reason: string };
export type CdpRelayReply = { error?: Error; result?: unknown };
export interface CdpRelayPort {
  readonly hello: { chrome: string; userAgent: string; storagePath?: string };
  readonly artifactsDir: string;
  call(required: { command: CdpRelayCommand; callback: (reply: CdpRelayReply) => void }): void;
  on(required: { listener: (event: CdpRelayEvent) => void }): () => void;
  close(required: Record<string, never>): void;
}
/** Fails with `unavailable` when the server runs without the desktop app (browser mode or CLI). */
export type OpenCdpRelay = (required: Record<string, never>) => Promise<Outcome<CdpRelayPort>>;
