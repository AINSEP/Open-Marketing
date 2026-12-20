import { createDeadlineSignal } from "@jini-ai/platform/fetch-with-timeout";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { CampaignDeploymentRequired, CallOptions, Outcome } from "@open-marketing/contracts";
import { failure, parse } from "./boundary.js";
import { adsGraphVersion, fetchGraphResponse } from "./instagram-fetch.js";

/** Meta reads the format from the upload's file name, so name it after the bytes' real signature. O(1). */
function imageFile(required: { bytes: Uint8Array }): { name: string; type: string } | null {
  const { bytes } = required;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { name: "image.jpg", type: "image/jpeg" };
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return { name: "image.png", type: "image/png" };
  return null;
}

/** Read up to 8 MiB and verify the reviewed digest and image signature. O(b) time. */
export async function readReviewedAdImage(required: { assets: CampaignDeploymentRequired["assets"]; assetId: string; digest?: string }, optional?: CallOptions): Promise<Outcome<{ bytes: Uint8Array; name: string; type: string; digest: string }>> {
  if (!required.assets) return failure({ code: "unavailable", message: "Image reader unavailable" });
  const maxBytes = 8 * 1024 * 1024;
  try {
    const image = await required.assets.readImage({ assetId: required.assetId, maxBytes }, optional);
    if (!image.ok) return image;
    const { bytes } = image.value;
    if (bytes.byteLength > maxBytes) return failure({ code: "conflict", message: "Reviewed image exceeds size limit" });
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (required.digest !== undefined && digest !== required.digest) return failure({ code: "conflict", message: "Reviewed image digest differs" });
    const file = imageFile({ bytes });
    if (!file) return failure({ code: "invalid_input", message: "Meta ad images must be JPEG or PNG" });
    return { ok: true, value: { bytes, digest, ...file } };
  } catch { return failure({ code: "unavailable", message: "Meta image outcome unknown" }); }
}

/** Read reviewed bytes before credentials; guarded host fetch owns final authority and audit.
 * O(b), at most 8 MiB; one multipart upload, 60s deadline, no retries.
 */
export async function uploadAdImage(required: { job: CampaignDeploymentRequired; assetId: string; digest: string }, optional?: CallOptions): Promise<Outcome<string>> {
  const { job } = required;
  const { signal, dispose } = createDeadlineSignal({ waitMs: 60000 }, { signal: optional?.signal });
  try {
    const image = await readReviewedAdImage({ assets: job.assets, assetId: required.assetId, digest: required.digest }, { signal });
    if (!image.ok) return image;
    const access = await job.dependencies.credentials.access({ connectionId: job.connectionId, accountId: job.accountId }, { signal });
    if (!access.ok) return access;
    const { bytes, name, type } = image.value;
    const body = new FormData(); body.set("filename", new Blob([new Uint8Array(bytes)], { type }), name);
    const { result: decoded } = await fetchGraphResponse({ fetch: job.dependencies.fetch,
      url: `https://graph.facebook.com/${adsGraphVersion}/act_${job.accountId}/adimages`,
      init: { method: "POST", body, headers: { Authorization: "Bearer " + access.value.accessToken }, redirect: "error", signal },
      credential: access.value, pacing: job.dependencies,
    });
    if (!decoded.ok) return decoded;
    const parsed = parse({ schema: z.object({ images: z.record(z.string(), z.object({ hash: z.string().min(1).max(256) })).refine(value => Object.keys(value).length === 1) }), input: decoded.value });
    return parsed.ok ? { ok: true, value: Object.values(parsed.value.images)[0].hash } : parsed;
  } catch { return failure({ code: "unavailable", message: "Meta image outcome unknown" }); }
  finally { dispose(); }
}
