import { z } from "zod";
import type { CallContext, CallOptions, Outcome } from "@open-marketing/contracts";
import type { VkDependencies } from "./ports.js";

/** No deployable plan exists until operation-specific vendor evidence is complete. */
export const campaignDeploymentPlanSchema = z.never();
interface Input { context: CallContext; operationId: string; plan: unknown; dependencies: VkDependencies }

/** Hold paused creation before credentials, checkpoints or egress; no active-then-pause fallback.
 * @returns Cancelled if aborted, otherwise unavailable; never a receipt.
 * @complexity O(1) time/space; zero I/O and zero retries.
 */
export function deployCampaignPaused(_required: Input & { checkpoint: unknown }, optional?: CallOptions): Promise<Outcome<never>> {
  return Promise.resolve(deploymentHold(optional));
}

/** Hold readback until scoped hierarchy and non-serving response contracts are verified.
 * @returns Cancelled or unavailable; no invented verification or read/write dispatch.
 * @complexity O(1) time/space; zero I/O and zero retries.
 */
export function readCampaignDeployment(_required: Input & { references: unknown }, optional?: CallOptions): Promise<Outcome<never>> {
  return Promise.resolve(deploymentHold(optional));
}

/** Cancellation precedes the operation evidence hold; no input payload is read.
 * @returns A fixed, non-retryable failure without secrets or provider content.
 * @complexity O(1) time/space; no I/O.
 */
function deploymentHold(optional?: CallOptions): Outcome<never> {
  const code = optional?.signal?.aborted ? "cancelled" : "unavailable";
  return { ok: false, error: { code, message: "VK request " + code, retryable: false } };
}
