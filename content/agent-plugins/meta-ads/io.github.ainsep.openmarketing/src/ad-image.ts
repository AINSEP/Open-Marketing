import { createHash } from "node:crypto";
import { z } from "zod";
import type { CampaignDeploymentRequired, CallOptions, Outcome } from "@open-marketing/contracts";
import { failure, parse } from "./boundary.js";
import { adsGraphVersion, graphResponse } from "./instagram-fetch.js";

/** Meta reads the format from the upload's file name, so name it after the bytes' real signature. O(1). */
function imageFile(required: { bytes: Uint8Array }): { name: string; type: string } | null {
  const { bytes } = required;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { name: "image.jpg", type: "image/jpeg" };
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return { name: "image.png", type: "image/png" };
  return null;
}

/** Read reviewed bytes before credentials; guarded host fetch owns final authority and audit.
 * O(b), at most 8 MiB; one multipart upload, 60s deadline, no retries.
 */
export async function uploadAdImage(required: { job: CampaignDeploymentRequired; assetId: string; digest: string }, optional?: CallOptions): Promise<Outcome<string>> {
  const { job } = required;
  if (!job.assets) return failure({ code: "unavailable", message: "Image reader unavailable" });
  const signal = AbortSignal.any([AbortSignal.timeout(60000), ...(optional?.signal ? [optional.signal] : [])]);
  try {
    const image = await job.assets.readImage({ assetId: required.assetId, maxBytes: 8 * 1024 * 1024 }, { signal });
    if (!image.ok) return image;
    if (image.value.bytes.byteLength > 8 * 1024 * 1024 || createHash("sha256").update(image.value.bytes).digest("hex") !== required.digest) return failure({ code: "conflict", message: "Reviewed image digest differs" });
    const access = await job.dependencies.credentials.access({ connectionId: job.connectionId, accountId: job.accountId }, { signal });
    if (!access.ok) return access;
    const file = imageFile({ bytes: image.value.bytes });
    if (!file) return failure({ code: "invalid_input", message: "Meta ad images must be JPEG or PNG" });
    const body = new FormData(); body.set("filename", new Blob([new Uint8Array(image.value.bytes)], { type: file.type }), file.name);
    const response = await job.dependencies.fetch(`https://graph.facebook.com/${adsGraphVersion}/act_${job.accountId}/adimages`, {
      method: "POST", body, headers: { Authorization: "Bearer " + access.value.accessToken }, redirect: "error", signal,
    });
    const decoded = await graphResponse({ response, token: access.value.accessToken, pacing: job.dependencies });
    if (!decoded.ok) return decoded;
    const parsed = parse({ schema: z.object({ images: z.record(z.string(), z.object({ hash: z.string().min(1).max(256) })).refine(value => Object.keys(value).length === 1) }), input: decoded.value });
    return parsed.ok ? { ok: true, value: Object.values(parsed.value.images)[0].hash } : parsed;
  } catch { return failure({ code: "unavailable", message: "Meta image outcome unknown" }); }
}
