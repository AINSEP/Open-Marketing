import { expect, it } from "vitest";
import { campaignDetailSchema, campaignEditReceiptSchema, campaignSummarySchema, updateCampaignSchema } from "../src/index.js";

const id = "fixture-campaign";
const summary = { id, title: "Spring flight", detail: "Local plan", status: "paused" };

it("keeps the summary and detail distinct on the shared wire", () => {
  const detail = { ...summary, revision: 2, missing: ["link"], ads: [{ creativeId: "asset" }], localState: "paused" };
  expect(campaignSummarySchema.parse(summary)).toEqual(summary);
  expect(campaignSummarySchema.safeParse(detail).success).toBe(false);
  expect(campaignDetailSchema.parse(detail)).toEqual(detail);
  expect(campaignDetailSchema.safeParse({ ...detail, approvalId: "forged" }).success).toBe(false);
});

it("binds local edits and receipts to a nonnegative revision without accepting authority fields", () => {
  const change = { campaignId: id, expectedRevision: 2, patch: { dailySpendCap: null, ads: [{ destinationUrl: "https://example.test" }] } };
  expect(updateCampaignSchema.parse(change)).toEqual(change);
  expect(updateCampaignSchema.safeParse({ ...change, patch: {} }).success).toBe(false);
  expect(updateCampaignSchema.safeParse({ ...change, patch: { approvalId: "forged" } }).success).toBe(false);
  const receipt = { campaignId: id, revision: 3, localState: "paused" };
  expect(campaignEditReceiptSchema.parse(receipt)).toEqual(receipt);
  expect(campaignEditReceiptSchema.safeParse({ ...receipt, revision: -1 }).success).toBe(false);
});

it("carries ad copy on edits and details, and a thumbnail with headline on the list summary", () => {
  const ad = { creativeId: "asset", destinationUrl: "https://example.test", headline: "Dewy Skin Tint", primaryText: "Glow all day.", callToAction: "shop_now" };
  expect(updateCampaignSchema.parse({ campaignId: id, expectedRevision: 0, patch: { ads: [ad] } }).patch.ads).toEqual([ad]);
  expect(campaignDetailSchema.parse({ ...summary, ads: [ad] }).ads).toEqual([ad]);
  const card = { ...summary, thumbnailId: "asset", headline: "Dewy Skin Tint" };
  expect(campaignSummarySchema.parse(card)).toEqual(card);
  expect(updateCampaignSchema.safeParse({ campaignId: id, expectedRevision: 0, patch: { ads: [{ ...ad, callToAction: "SHOP_NOW" }] } }).success).toBe(false);
});

it("rejects ads that reuse an image within the same campaign", () => {
  const image = { creativeId: "asset" };
  const link = { destinationUrl: "https://example.test" };
  const change = { campaignId: id, expectedRevision: 0 };
  expect(updateCampaignSchema.parse({ ...change, patch: { ads: [image, link] } }).patch.ads).toEqual([image, link]);
  const result = updateCampaignSchema.safeParse({ ...change, patch: { ads: [image, { ...image, ...link }] } });
  expect(result.error?.issues).toContainEqual(expect.objectContaining({
    path: ["patch", "ads"],
    message: "Image IDs must be unique",
  }));
});
