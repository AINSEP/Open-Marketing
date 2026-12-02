import { expect, it } from "vitest";
import { deployCampaignPaused, readCampaignDeployment } from "../src/campaign-deployment.js";
import { context, deploymentFixture, deploymentRows, pausedPlan } from "./fixtures.js";

it("denies a mismatched installed currency before journaling or egress", async () => {
  const f = deploymentFixture({ response: () => { throw new Error("Mismatched currency must not reach Pinterest"); } });
  const dependencies = { ...f.dependencies, configuration: { ...f.dependencies.configuration, currency: "EUR" } };
  expect(await deployCampaignPaused({ context, operationId: "launch", plan: pausedPlan, checkpoint: f.checkpoint, dependencies })).toEqual({
    ok: false, error: { code: "conflict", message: "Pinterest request conflict", retryable: false },
  });
  expect({ journal: f.journal, requests: f.calls }).toEqual({ journal: [], requests: [] });
});

it("retains a candidate ID if acknowledgement checkpointing throws", async () => {
  const f = deploymentFixture({
    checkpointHook: ({ phase }) => {
      if (phase === "acknowledged") throw new Error("Checkpoint storage disconnected");
    },
    response: ({ call }) => {
      if (call.url !== "https://api.pinterest.com/v5/ad_accounts/123/campaigns" || call.init.method !== "POST" ||
          call.init.body !== JSON.stringify([{ ...pausedPlan.campaign, ad_account_id: "123" }])) throw new Error("Unexpected launch request");
      return Response.json({ items: [{ data: deploymentRows.campaigns }] });
    },
  });
  expect(await deployCampaignPaused({ context, operationId: "launch", plan: pausedPlan, checkpoint: f.checkpoint, dependencies: f.dependencies })).toEqual({
    ok: true, value: { status: "unknown", references: { campaign: "456" }, entityIds: ["456"], hierarchy: [] },
  });
  expect(f.calls.map(call => [call.init.method, call.url])).toEqual([["POST", "https://api.pinterest.com/v5/ad_accounts/123/campaigns"]]);
});

it("preserves a saved orphan ad without scanning or recreating parents", async () => {
  const f = deploymentFixture({ response: () => { throw new Error("Missing campaign must not trigger lookup"); } });
  const references = { ad: "678" };
  expect(await readCampaignDeployment({ context, operationId: "launch", plan: pausedPlan, dependencies: f.dependencies, references })).toEqual({
    ok: true, value: { status: "unknown", references, entityIds: ["678"], hierarchy: [] },
  });
  expect(f.calls).toEqual([]);
});
