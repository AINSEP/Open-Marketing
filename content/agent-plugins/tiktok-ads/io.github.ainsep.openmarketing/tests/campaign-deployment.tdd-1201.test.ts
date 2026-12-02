import { expect, it } from "vitest";
import { pluginConfigurationSchema } from "@open-marketing/contracts";
import type { CampaignDeploymentRequired } from "@open-marketing/contracts";
import { campaignDeploymentPlanSchema, deployCampaignPaused, readCampaignDeployment } from "../src/campaign-deployment.js";
import { adgroup, binding, campaign, clock, context, fixture, serviceContext } from "./fixtures.js";

const plan = { campaign, adgroup: { ...adgroup, campaignId: { from: "campaign" }, scheduleEnd: "2026-10-15 00:00:00" },
  ad: { kind: "create-ad-paused", name: "Traffic", adgroupId: { from: "adgroup" }, adFormat: "SINGLE_IMAGE", identityType: "CUSTOMIZED_USER",
    identityId: "identity", imageIds: ["image"], text: "Visit us", landingPageUrl: "https://example.com/signup" } };
function deployment({ checkpoint }: { checkpoint: CampaignDeploymentRequired["checkpoint"] }) {
  const f = fixture({ kind: "fetch", fetch: async () => { throw new Error("Unexpected TikTok deployment dispatch"); } });
  const input: CampaignDeploymentRequired = {
    context, operationId: "operation", connectionId: "connection", accountId: "123", plan,
    saved: { references: {}, record: null }, checkpoint,
    dependencies: {
      configuration: pluginConfigurationSchema.parse({ ...binding, settings: {} }),
      clock, observer: { observe() {} }, wait: async () => ({ ok: true, value: undefined }), fetch: f.fetch,
      credentials: { access: (request, options) => f.credentials.access({ ...request, context: serviceContext }, options) },
    },
  };
  return { input, egress: f };
}

it("refuses one-cent daily budget drift across the hierarchy", () => {
  const changed = { ...plan, campaign: { ...plan.campaign, budget: 20.01 } };
  expect(campaignDeploymentPlanSchema.safeParse(changed).success).toBe(false);
});

it("stops before egress when the checkpoint store throws", async () => {
  const checkpoint = async () => { throw new Error("Checkpoint storage unavailable"); };
  const { input, egress } = deployment({ checkpoint });
  expect(await deployCampaignPaused(input)).toEqual({
    ok: true, value: { status: "unknown", state: "paused", references: {}, entityIds: [], hierarchy: [] },
  });
  expect(egress.credentialCalls).toEqual([]);
});

it("preserves saved child references when readback lacks the parent ID", async () => {
  const { input, egress } = deployment({ checkpoint: async () => { throw new Error("Readback cannot checkpoint"); } });
  const references = { adgroup: "457" };
  expect(await readCampaignDeployment({ ...input, saved: { references, record: null } })).toEqual({
    ok: true, value: { status: "unknown", state: "paused", references: { adgroup: "457" }, entityIds: ["457"], hierarchy: [] },
  });
  expect(egress.credentialCalls).toEqual([]);
});
