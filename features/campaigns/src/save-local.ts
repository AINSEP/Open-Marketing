import { digestSchema, type CallOptions, type Outcome } from "@open-marketing/contracts";
import type { CampaignDependencies } from "./dependencies.js";
import { saveLocalCampaignRecordSchema, type NeutralCampaignRecord, type SaveLocalCampaign } from "./neutral-launch.js";
import { digest, fail, parseBoundary, success } from "./rules.js";

/** Local Paused is a planning transition only. Validate owned image revisions and
 * write once to the scoped repository. Never resolve an account or queue work. */
export async function saveLocalCampaign(required: { dependencies: CampaignDependencies; input: SaveLocalCampaign }, optional?: CallOptions): Promise<Outcome<NeutralCampaignRecord>> {
  const parsed = parseBoundary({ schema: saveLocalCampaignRecordSchema, input: required.input });
  if (!parsed.ok) return parsed;
  const { localImage, repo } = required.dependencies;
  if (!parsed.value.localState) return repo.saveNeutral(parsed.value, optional);
  if (!localImage) return fail({ code: "unavailable", message: "Workspace images are unavailable" });
  const checked = await verifyLocalImages({ ...parsed.value, localImage }, optional);
  return checked.ok ? repo.saveNeutral(parsed.value, optional) : checked;
}

/** A single image uses its Media digest. A set binds the ordered content digests. */
async function verifyLocalImages({ context, campaign, localImage }: SaveLocalCampaign & { localImage: NonNullable<CampaignDependencies["localImage"]> }, optional?: CallOptions): Promise<Outcome<void>> {
  const hashes: string[] = [];
  for (const { creativeId } of campaign.ads) {
    const result = await localImage({ context, assetId: creativeId }, optional);
    if (!result.ok) return result;
    const parsed = parseBoundary({ schema: digestSchema, input: result.value.sha256 });
    if (!parsed.ok) return parsed;
    hashes.push(parsed.value);
  }
  const expected = hashes.length === 1 ? hashes[0] : digest({ value: hashes });
  return expected === campaign.creativeDigest ? success({ value: undefined })
    : fail({ code: "conflict", message: "The saved image has changed. Read it from Media and try again." });
}
