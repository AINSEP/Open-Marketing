import { expect, it } from "vitest";
import { campaignDeploymentPlanSchema, deployCampaignPaused, readCampaignDeployment } from "../src/campaign-deployment.js";
import { context, fixture } from "./fixtures.js";

const unavailable = { ok: false, error: {
  code: "unavailable",
  message: "Reddit PAUSED deployment unavailable: official v3 create, ownership and readback schemas remain unverified",
  retryable: false,
} };

it("rejects even an empty plan while deployment is parked", () => {
  expect(campaignDeploymentPlanSchema.safeParse({}).success).toBe(false);
});

it("refuses dispatch before checkpointing or provider effects", async () => {
  const f = fixture();
  const checkpoints: unknown[] = [];
  const checkpoint: Parameters<typeof deployCampaignPaused>[0]["checkpoint"] = async event => {
    checkpoints.push(event);
    return { ok: true as const, value: undefined };
  };
  expect(await deployCampaignPaused({
    context, operationId: "operation", plan: { configured_status: "PAUSED" }, dependencies: f.dependencies, checkpoint,
  })).toEqual(unavailable);
  expect({ checkpoints, credentials: f.credentialCalls, providerRequests: f.calls }).toEqual({
    checkpoints: [], credentials: [], providerRequests: [],
  });
});

it("refuses readback while preserving fixed references", async () => {
  const f = fixture();
  const references = { campaign: "127", adGroup: "159" };
  expect(await readCampaignDeployment({ context, operationId: "operation", references, plan: {}, dependencies: f.dependencies })).toEqual(unavailable);
  expect({ references, credentials: f.credentialCalls, providerRequests: f.calls }).toEqual({
    references: { campaign: "127", adGroup: "159" }, credentials: [], providerRequests: [],
  });
});
