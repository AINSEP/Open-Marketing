import { neutralCampaignLaunchSchema } from "@open-marketing/contracts";
import { expect, it } from "vitest";
import { deployCampaignPaused, translateCampaign } from "../src/index.js";
import { context, deploymentFixture, deploymentRows, launchInput } from "./fixtures.js";

const lifetimeBudget = { currency: "GBP", minorUnits: 2500 };
const target = { pluginId: "fixture", connectionId: "connection", accountId: "123",
  lifetimeBudget, expectedExposure: lifetimeBudget };
const destinationUrl = "https://example.test/offer";

function requestedCampaign({ max = 43, interest = "Gardening" }: { max?: number; interest?: string } = {}) {
  const { creativeIds: [creativeId], ...draft } = launchInput.campaign;
  return neutralCampaignLaunchSchema.parse({ ...draft, schemaVersion: 2, operationId: "launch", targets: [target],
    ads: [{ creativeId, destinationUrl }], audience: { countries: ["GB"], ageRange: { min: 24, max },
      gender: "female", interests: [interest] } });
}

const resolved = { ...(launchInput.resolved as object), destinationUrl, interests: [{ name: "Gardening", id: "821" }] };

it("reviews and sends the exact total budget and targeting on a paused deployment", async () => {
  const campaign = requestedCampaign();
  const prepared = translateCampaign({ campaign, target, resolved });
  expect(prepared).toMatchObject({ ok: true, review: { lifetimeBudget, ages: { min: 24, max: 43 }, gender: "female",
    interests: ["Gardening"], state: "paused", window: campaign.schedule.window } });
  if (!prepared.ok) throw new Error(prepared.error.message);

  const { daily_spend_cap: _daily, ...campaignRow } = deploymentRows.campaigns;
  const targeting_spec = { LOCATION: ["GB"], MINIMUM_AGE: "24", MAXIMUM_AGE: "43", GENDER: ["female"], INTEREST: ["821"] };
  const rows = { ...deploymentRows, campaigns: { ...campaignRow, lifetime_spend_cap: 25000000 },
    ad_groups: { ...deploymentRows.ad_groups, targeting_spec } };
  const fixture = deploymentFixture({ response: ({ call }) => {
    const key = call.url.split("/")[6] as keyof typeof rows;
    const row = rows[key];
    return Response.json(call.init.method === "POST" ? { items: [{ data: row }] } : row);
  } });
  expect(await deployCampaignPaused({ context, operationId: "launch", plan: prepared.value, ...fixture }))
    .toMatchObject({ ok: true, value: { status: "acknowledged" } });
  const [{ init: first }, , { init: group }] = fixture.calls;
  const { id: _campaignId, ...campaignBody } = rows.campaigns;
  const { id: _groupId, ad_account_id: _accountId, ...groupBody } = rows.ad_groups;
  expect(JSON.parse(String(first.body))).toEqual([campaignBody]);
  expect(JSON.parse(String(group.body))).toEqual([groupBody]);

  const drifted = deploymentFixture({ response: ({ index }) => index === 1
    ? Response.json({ items: [{ data: rows.campaigns }] })
    : Response.json({ ...rows.campaigns, daily_spend_cap: 10000000 }) });
  expect(await deployCampaignPaused({ context, operationId: "launch", plan: prepared.value, ...drifted }))
    .toMatchObject({ ok: true, value: { status: "unknown" } });
  expect(drifted.calls.map(({ init }) => init.method)).toEqual(["POST", "GET"]);
});

it("refuses unsupported ages, unresolved interests and a different saved destination", () => {
  for (const campaign of [requestedCampaign({ max: 66 }), requestedCampaign({ interest: "Painting" })]) {
    expect(translateCampaign({ campaign, target, resolved })).toMatchObject({ ok: false, error: { code: "not_implemented" } });
  }
  expect(translateCampaign({ campaign: requestedCampaign(), target, resolved: { ...resolved, destinationUrl: "https://example.test/other" } }))
    .toMatchObject({ ok: false, error: { code: "conflict" } });
});
