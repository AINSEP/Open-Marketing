import { expect, it } from "vitest";
import { deployCampaignPaused, readCampaignDeployment } from "../src/campaign-deployment.js";
import { translateCampaign } from "../src/campaign-translation.js";
import type { CampaignTranslationInput } from "../src/campaign-translation.js";
import type { SnapchatDeploymentInput } from "../src/ports.js";

const accountId = "11111111-1111-1111-1111-111111111111";
const campaignId = "33333333-3333-3333-3333-333333333333";
const scope = { ownerId: "owner", workspaceId: "workspace" };
const configuration = { scope, accountId, connectionId: "connection", currency: "USD", timezone: "America/Los_Angeles", apiVersion: "v1" as const, pluginDigest: "a".repeat(64) };
const creative = "22222222-2222-2222-2222-222222222222";
const now = Date.parse("2026-10-01T07:00:00Z");
const neutral: CampaignTranslationInput = {
  campaign: { name: "Website", objective: "traffic", schedule: { timezone: configuration.timezone, window: { start: now, end: now + 86400000 } },
    audience: { countries: ["US", "CA"] }, creativeIds: ["asset"], creativeDigest: "a".repeat(64) },
  target: { accountId, dailyBudget: { currency: "USD", minorUnits: 500 } },
  resolved: { accountId, currency: "USD", currencyExponent: 2, timezone: configuration.timezone, creativeId: "asset", creativeDigest: "a".repeat(64),
    providerCreativeId: creative, creativeAccountId: accountId, creativeType: "WEB_VIEW", bid: { currency: "USD", minorUnits: 1 } },
};
function deployment({ fetch }: Pick<SnapchatDeploymentInput["dependencies"], "fetch">) {
  const translated = translateCampaign(neutral);
  if (!translated.ok) throw new Error("Fixture did not translate");
  const credentialRequests: unknown[] = [];
  const checkpoints: unknown[] = [];
  const input: SnapchatDeploymentInput = {
    context: { scope, principal: { kind: "owner", ownerId: "owner" }, correlationId: "correlation", traceId: "trace", runId: "run" },
    operationId: "launch", plan: translated.value,
    dependencies: { configuration, fetch, clock: { now: () => now }, observer: { observe() {} },
      credentials: { async access(request) {
        credentialRequests.push(request);
        return { ok: true, value: { accessToken: "fixture-token" } };
      } },
    },
    checkpoint: async event => {
      checkpoints.push(event);
      return { ok: true, value: undefined };
    },
  };
  return { input, credentialRequests, checkpoints };
}

it("refuses launch if a bound creative no longer proves ownership", async () => {
  const { input, checkpoints } = deployment({ fetch: async (url, init) => {
    if (String(url) !== "https://adsapi.snapchat.com/v1/creatives/" + creative || init?.method !== "GET") throw new Error("Unexpected deployment request");
    return Response.json({ request_status: "SUCCESS", creatives: [{
      sub_request_status: "SUCCESS", creative: { id: creative, ad_account_id: campaignId, type: "WEB_VIEW" },
    }] });
  } });
  expect(await deployCampaignPaused(input)).toEqual({
    ok: true, value: { status: "unknown", references: {}, entityIds: [], hierarchy: [] },
  });
  expect(checkpoints).toEqual([]);
});

it("returns remaining saved IDs without lookup when the campaign ID is missing", async () => {
  const { input, credentialRequests } = deployment({ fetch: async () => { throw new Error("Unexpected readback request"); } });
  const references = { squad: "44444444-4444-4444-4444-444444444444" };
  expect(await readCampaignDeployment({ ...input, references })).toEqual({
    ok: true, value: { status: "unknown", references, entityIds: [references.squad], hierarchy: [] },
  });
  expect(credentialRequests).toEqual([]);
});
