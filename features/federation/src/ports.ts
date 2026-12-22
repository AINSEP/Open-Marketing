import type { Outcome, CallContext, CallOptions } from "@open-marketing/contracts";
import type { ExternalToolCall, ExternalToolResult } from "./types.js";

/** Server-only egress. The opaque broker reference is never placed in arguments or results.
 * Probe dispatchFence again after session initialization, immediately before actual tool egress. */
export interface McpTransportPort {
  invoke(required: { context: CallContext; call: ExternalToolCall; credentialReference: string; dispatchFence: { isCurrent: () => boolean } }, optional?: CallOptions): Promise<Outcome<ExternalToolResult>>;
  dispose(required: { connectionId: string }, optional?: CallOptions): Promise<Outcome<void>>;
}
