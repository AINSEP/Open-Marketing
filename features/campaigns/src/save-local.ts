import { campaignImageIds } from "@open-marketing/campaign-wire";
import { digestSchema, type CallOptions, type Outcome } from "@open-marketing/contracts";
import type { CampaignDependencies } from "./dependencies.js";
import { saveLocalCampaignRecordSchema, type NeutralCampaignRecord, type SaveLocalCampaign } from "./neutral-launch.js";
import { digest, fail, parseBoundary, success } from "./rules.js";

/** Local planning verifies only supplied images. Never resolve an account or queue work. */
export async function saveLocalCampaign(required: { dependencies: CampaignDependencies; input: SaveLocalCampaign }, optional?: CallOptions): Promise<Outcome<NeutralCampaignRecord>> {
  const parsed = parseBoundary({ schema: saveLocalCampaignRecordSchema, input: required.input });
  if (!parsed.ok) return parsed;
  const { localImage, repo } = required.dependencies;
  const { context, campaign } = parsed.value;
  const ids = campaignImageIds(campaign);
  if (!ids.length) return repo.saveNeutral(parsed.value, optional);
  const checked = await localCreativeDigest({ context, ids, localImage }, optional);
  if (!checked.ok) return checked;
  return checked.value === campaign.creativeDigest ? repo.saveNeutral(parsed.value, optional)
    : fail({ code: "conflict", message: "The saved image has changed. Read it from Media and try again." });
}

/** One image uses its Media digest. A set binds the ordered content digests. */
export async function localCreativeDigest({ context, ids, localImage }: Pick<SaveLocalCampaign, "context"> &
  Pick<CampaignDependencies, "localImage"> & { ids: string[] }, optional?: CallOptions): Promise<Outcome<string | undefined>> {
  if (!ids.length) return success({ value: undefined });
  if (!localImage) return fail({ code: "unavailable", message: "Workspace images are unavailable" });
  const hashes: string[] = [];
  for (const assetId of ids) {
    const result = await localImage({ context, assetId }, optional);
    if (!result.ok) return result;
    const parsed = parseBoundary({ schema: digestSchema, input: result.value.sha256 });
    if (!parsed.ok) return parsed;
    hashes.push(parsed.value);
  }
  return success({ value: hashes.length === 1 ? hashes[0] : digest({ value: hashes }) });
}
