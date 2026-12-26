import { z } from "zod";
import type { CallOptions, CampaignDeploymentRequired, Outcome } from "@open-marketing/contracts";
import { audienceMemberParameters, decodeAudienceReceipt } from "./audiences.js";
import { digest, failure } from "./boundary.js";
import { sha256 } from "./capi-normalization.js";
import { vendorIdSchema } from "./commands.js";

type Input = {
  job: CampaignDeploymentRequired;
  references: Record<string, string>;
  post(required: { path: string; parameters: Record<string, string> }, options?: CallOptions): Promise<Outcome<unknown>>;
};

/** Provision only when an eligible member is ready. The host holds consent through each upload.
 * The acknowledged ID is durable even if the member write or later deployment fails.
 * @example await populateSavedExclusion({ job, references, post })
 * @complexity One create and up to 500 bounded member writes.
 */
export async function populateSavedExclusion(input: Input, options?: CallOptions): Promise<Outcome<void>> {
  const { job } = input;
  if (!job.exclusionMembers) return failure({ code: "forbidden", message: "A saved exclusion requires the workspace launch approval" });
  if (!vendorIdSchema.safeParse(job.accountId).success) return failure({ code: "invalid_input", message: "Invalid exclusion ad account" });
  return job.exclusionMembers.send({ add: async ({ emailSha256 }, optional) => {
    if (!sha256.safeParse(emailSha256).success) return failure({ code: "invalid_input", message: "Invalid exclusion member identifier" });
    const audience = await exclusionAudience(input, optional);
    if (!audience.ok) return audience;
    return addExclusionMember({ ...input, audienceId: audience.value, emailSha256 }, optional);
  } }, options);
}

async function exclusionAudience({ job, references, post }: Input, options?: CallOptions): Promise<Outcome<string>> {
  if (references.exclusion) return { ok: true, value: references.exclusion };
  const step = "exclusion";
  const intent = await job.checkpoint({ step, phase: "dispatch", references: { ...references } });
  if (!intent.ok) return intent;
  const marker = digest({ value: [job.operationId, job.accountId] }).slice(0, 16);
  const created = await post({ path: `act_${job.accountId}/customaudiences`, parameters: {
    name: "Campaign exclusion " + marker, subtype: "CUSTOM", customer_file_source: "USER_PROVIDED_ONLY",
  } }, options);
  if (!created.ok) return created;
  const receipt = z.object({ id: vendorIdSchema }).safeParse(created.value);
  if (!receipt.success) return failure({ code: "protocol_mismatch", message: "Exclusion audience creation outcome unknown" });
  references.exclusion = receipt.data.id;
  const saved = await job.checkpoint({ step, phase: "acknowledged", references: { ...references } });
  return saved.ok ? { ok: true, value: receipt.data.id } : saved;
}

async function addExclusionMember({ job, post, audienceId, emailSha256 }: Input & { audienceId: string; emailSha256: string }, options?: CallOptions): Promise<Outcome<void>> {
  const argumentsDigest = digest({ value: [job.operationId, audienceId, emailSha256] });
  const receipt = await post({ path: audienceId + "/users", parameters: audienceMemberParameters({ emailSha256, argumentsDigest }) }, options);
  const member = decodeAudienceReceipt({ audienceId, receipt });
  if (!member.ok) return member;
  return member.value.status === "accepted" ? { ok: true, value: undefined }
    : failure({ code: "protocol_mismatch", message: "Exclusion member upload outcome unknown" });
}
