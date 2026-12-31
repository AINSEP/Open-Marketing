import { checkMissingItems, editReceipt } from "../src/campaign-edit.rules.js";
import { expect, it } from "vitest";
import { createCampaignService, type NeutralCampaignLaunch } from "../index.js";
import { context, fixture, otherContext, value } from "./fixtures.js";

const campaign: NeutralCampaignLaunch = {
  schemaVersion: 2, operationId: "edit-source", name: "Spring", objective: "traffic",
  schedule: { window: { start: 1000, end: 2000 }, timezone: "UTC" }, audience: { countries: ["US"] },
  ads: [{ creativeId: "workspace-image", destinationUrl: "https://example.test/" }],
  creativeDigest: "f".repeat(64), targets: [],
};

// A draft can only be saved with an ad account chosen.
const targets = [{ pluginId: "fixture", connectionId: "c", accountId: "a",
  dailyBudget: { currency: "USD", minorUnits: 500 }, expectedExposure: { currency: "USD", minorUnits: 500 } }];

async function savedCampaign({ sent = false, localState }: { sent?: boolean; localState?: "paused" }) {
  const env = await fixture();
  const service = createCampaignService({ ...env,
    async localImage({ assetId }) { return { ok: true, value: { sha256: (assetId === "workspace-image" ? "f" : "b").repeat(64) } }; },
    async deployed() { return { ok: true, value: sent }; } });
  const { campaignId } = value({ outcome: await service.saveLocal({ context, campaign: localState ? campaign : { ...campaign, targets }, localState }) });
  const read = async () => value({ outcome: await service.getLocal({ context, campaignId }) });
  return { service, campaignId, read };
}

it("saves an edit once and refuses a second edit from the old revision", async () => {
  const { service, campaignId, read } = await savedCampaign({ localState: "paused" });
  const edit = { context, campaignId, expectedRevision: 0 };
  expect(await service.updateLocal({ ...edit, patch: { name: "Summer" } })).toMatchObject({ ok: true, value: { campaignId, revision: 1 } });
  expect(await service.updateLocal({ ...edit, patch: { name: "Autumn" } })).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(await service.updateLocal({ ...edit, context: otherContext, patch: { name: "Autumn" } })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(await read()).toMatchObject({ revision: 1, campaign: { ...campaign, name: "Summer" } });
});

it("refreshes the image digest when the ads change", async () => {
  const { service, campaignId, read } = await savedCampaign({ localState: "paused" });
  const ads = [{ creativeId: "new-image", destinationUrl: "https://example.test/new" }];
  expect(await service.updateLocal({ context, campaignId, expectedRevision: 0, patch: { ads } })).toMatchObject({ ok: true });
  expect(await read()).toMatchObject({ campaign: { ads, creativeDigest: "b".repeat(64) } });
});

it("refuses a daily limit on a draft that is not saved as Paused", async () => {
  const { service, campaignId, read } = await savedCampaign({});
  const patch = { dailySpendCap: { currency: "USD", minorUnits: 500 } };
  expect(await service.updateLocal({ context, campaignId, expectedRevision: 0, patch })).toMatchObject({ ok: false, error: { code: "invalid_input", message: "Save this draft as Paused before adding a daily limit" } });
  expect((await read())?.dailySpendCap).toBeUndefined();
});

it("keeps a sent campaign unchanged but lets it be copied under a new operation", async () => {
  const { service, campaignId, read } = await savedCampaign({ sent: true, localState: "paused" });
  const ref = { context, campaignId, expectedRevision: 0 };
  expect(await service.updateLocal({ ...ref, patch: { name: "Summer" } })).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(await service.deleteLocal(ref)).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(await read()).toMatchObject({ campaign });
  expect(await service.duplicateLocal({ context, campaignId, operationId: campaign.operationId })).toMatchObject({ ok: false, error: { code: "conflict" } });
  const copy = value({ outcome: await service.duplicateLocal({ context, campaignId, operationId: "edit-copy" }) });
  expect(copy.campaignId).not.toBe(campaignId);
  expect(await service.getLocal({ context, campaignId: copy.campaignId }))
    .toMatchObject({ ok: true, value: { campaign: { name: "Spring (copy)", operationId: "edit-copy" } } });
});

it("keeps the derived copy name well-formed when its length limit falls inside an emoji", async () => {
  const { service, campaignId } = await savedCampaign({ localState: "paused" });
  const prefix = "a".repeat(192);
  value({ outcome: await service.updateLocal({ context, campaignId, expectedRevision: 0, patch: { name: prefix + "🌱 sale" } }) });
  const copy = value({ outcome: await service.duplicateLocal({ context, campaignId, operationId: "emoji-copy" }) });
  expect(await service.getLocal({ context, campaignId: copy.campaignId }))
    .toMatchObject({ ok: true, value: { campaign: { name: prefix + " (copy)" } } });
});

it("deletes an unsent campaign", async () => {
  const { service, campaignId, read } = await savedCampaign({});
  expect(await service.deleteLocal({ context, campaignId, expectedRevision: 0 })).toMatchObject({ ok: true, value: { campaignId } });
  expect(await read()).toBeNull();
});

const targetCostPerLead = { currency: "USD", minorUnits: 1500 };

it("keeps the offer and cost target until they are cleared with null", async () => {
  const { service, campaignId, read } = await savedCampaign({ localState: "paused" });
  const edit = { context, campaignId };
  expect((await read())?.offer).toBeUndefined();
  expect(await service.updateLocal({ ...edit, expectedRevision: 0, patch: { offer: "Starter kit", targetCostPerLead } })).toMatchObject({ ok: true });
  expect(await service.updateLocal({ ...edit, expectedRevision: 1, patch: { name: "Summer" } })).toMatchObject({ ok: true });
  expect(await read()).toMatchObject({ offer: "Starter kit", targetCostPerLead });
  const copy = value({ outcome: await service.duplicateLocal({ context, campaignId, operationId: "goal-copy" }) });
  expect(await service.getLocal({ context, campaignId: copy.campaignId })).toMatchObject({ ok: true, value: { offer: "Starter kit", targetCostPerLead } });
  expect(await service.updateLocal({ ...edit, expectedRevision: 2, patch: { offer: null, targetCostPerLead: null } })).toMatchObject({ ok: true });
  expect((await read())?.offer).toBeUndefined();
  expect((await read())?.targetCostPerLead).toBeUndefined();
});

it("reports every missing launch field before a local draft can be published", () => {
  expect(editReceipt({ campaignId: "local" })).toEqual({ campaignId: "local", revision: 0, localState: "draft" });
  expect(checkMissingItems({ campaign: { ...campaign, ads: [] } })).toMatchObject({
    error: { code: "invalid_input", message: "Missing: image, link, ad account" },
  });
  expect(checkMissingItems({ campaign: { ...campaign, targets } })).toEqual({ ok: true, value: undefined });
});
