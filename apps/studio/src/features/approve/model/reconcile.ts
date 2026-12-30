import type { Outcome, ToolOperation } from "@open-marketing/contracts";
import type { StudioApiPort, StudioRuntime } from "../../../shared/api/index.js";

export type CardStatus = "pending" | "submitting" | "recorded" | "done" | "failed" | "expired";

/** A timed-out reply is not a decision: the durable operation record is the authority. Poll it
 * until it is terminal or the card expires, so a slow but successful dispatch still reads done.
 * @complexity O(expiry / 1s) bounded reads; each read is aborted with the card.
 */
export async function reconcileApproval(required: { api: StudioApiPort; runtime: StudioRuntime; operationId: string; expiresAt: number; signal: AbortSignal }): Promise<CardStatus> {
  const { api, runtime, signal } = required;
  while (!signal.aborted) {
    const now = runtime.clock.now({});
    if (now >= required.expiresAt) return "expired";
    const read = await api.operation?.({ operationId: required.operationId, signal }).catch(() => { /* A failed read is inconclusive. Reconcile until the card expires. */ return undefined; });
    if (signal.aborted) break;
    const settled = settledStatus({ read, operationId: required.operationId });
    if (settled) return settled;
    await runtime.timers.wait({ delayMs: Math.min(1000, required.expiresAt - now), signal }).catch(() => { /* Cancellation can interrupt the delay. The loop stops at its signal check. */ return undefined; });
  }
  return "failed";
}

/** A readable operation decides the card; pending keeps polling and an unreadable one is not a success. */
function settledStatus(required: { read: Outcome<ToolOperation> | undefined; operationId: string }): CardStatus | undefined {
  const { read } = required;
  if (!read?.ok || read.value.operationId !== required.operationId) return "failed";
  if (read.value.status === "pending") return undefined;
  return read.value.status === "completed" ? "done" : "failed";
}
