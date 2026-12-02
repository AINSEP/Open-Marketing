import { expect, it } from "vitest";
import { pluginConfigurationSchema } from "@open-marketing/contracts";
import type { CampaignDeploymentRequired } from "@open-marketing/contracts";
import { deployCampaignPaused, readCampaignDeployment } from "../src/campaign-deployment.js";
import { campaign, configuration, context, draft, fixture } from "./fixtures.js";

const { campaignGroupId: _parent, ...child } = campaign as Extract<typeof campaign, { kind: "create_campaign_paused" }>;
const plan = { group: draft, campaign: { ...child, kind: "create_campaign_draft", campaignGroupId: { from: "group" } },
  creative: { kind: "create_creative_draft", campaignId: { from: "campaign" }, reference: "urn:li:share:987" } };
function deployment({ currency = "USD", checkpoint }: { currency?: string; checkpoint: CampaignDeploymentRequired["checkpoint"] }) {
  const f = fixture();
  const accountRequests: string[] = [];
  const input: CampaignDeploymentRequired = {
    context, operationId: "launch", plan, connectionId: "connection", accountId: "123",
    saved: { references: {}, record: null }, checkpoint,
    dependencies: {
      ...f.dependencies, configuration: pluginConfigurationSchema.parse({ scope: context.scope, connectionId: "connection", accountId: "123", pluginDigest: configuration.pluginDigest, settings: {} }),
      wait: async () => ({ ok: true, value: undefined }),
      fetch: async (url, init) => {
        if (String(url) !== "https://api.linkedin.com/rest/adAccounts/123" || init?.method !== "GET") throw new Error("Expected only account metadata");
        accountRequests.push(String(url));
        return Response.json({ id: 123, currency });
      },
    },
  };
  return { input, accountRequests, credentialCalls: f.credentialCalls };
}
const allowedCheckpoint: CampaignDeploymentRequired["checkpoint"] = async () => ({ ok: true, value: undefined });

it("returns an unknown draft when the durable checkpoint throws", async () => {
  const checkpoint = async () => { throw new Error("Checkpoint storage unavailable"); };
  const { input, accountRequests, credentialCalls } = deployment({ checkpoint });
  expect(await deployCampaignPaused(input)).toEqual({
    ok: true, value: { status: "unknown", state: "draft", references: {}, entityIds: [], hierarchy: [] },
  });
  expect(accountRequests).toEqual(["https://api.linkedin.com/rest/adAccounts/123"]);
  expect(credentialCalls).toEqual([{ connectionId: "connection", accountId: "123" }]);
});

it("rejects the plan if its budget currency differs from live metadata", async () => {
  const checkpoints: unknown[] = [];
  const checkpoint: CampaignDeploymentRequired["checkpoint"] = async event => {
    checkpoints.push(event);
    return { ok: true, value: undefined };
  };
  const { input, accountRequests } = deployment({ currency: "EUR", checkpoint });
  expect(await deployCampaignPaused(input)).toEqual({
    ok: false, error: { code: "invalid_input", message: "LinkedIn request invalid_input", retryable: false },
  });
  expect({ accountRequests, checkpoints }).toEqual({ accountRequests: ["https://api.linkedin.com/rest/adAccounts/123"], checkpoints: [] });
});

it("refuses reconciliation under a different connection before getting metadata", async () => {
  const { input, accountRequests, credentialCalls } = deployment({ checkpoint: allowedCheckpoint });
  expect(await readCampaignDeployment({ ...input, connectionId: "foreign" })).toEqual({
    ok: false, error: { code: "forbidden", message: "LinkedIn request forbidden", retryable: false },
  });
  expect({ accountRequests, credentialCalls }).toEqual({ accountRequests: [], credentialCalls: [] });
});
