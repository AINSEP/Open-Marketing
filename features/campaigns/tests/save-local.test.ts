import { expect, it, vi } from "vitest";
import { createCampaignService, type NeutralCampaignLaunch } from "../index.js";
import { context, fixture } from "./fixtures.js";

const campaign: NeutralCampaignLaunch = {
  schemaVersion: 2, operationId: "local-preview", name: "Local preview", objective: "traffic",
  schedule: { window: { start: 1000, end: 2000 }, timezone: "UTC" }, audience: { countries: ["US"] },
  ads: [{ creativeId: "workspace-image", destinationUrl: "https://example.test/" }],
  creativeDigest: "f".repeat(64), targets: [],
};

it("saves a scoped image as local Paused without capability, safety, or outbox calls", async () => {
  const env = await fixture();
  const effects = [vi.spyOn(env.capabilities, "createPaused"), vi.spyOn(env.safety, "authorizeCreation"), vi.spyOn(env.jobs, "enqueue")];
  const localImage = vi.fn(async () => ({ ok: true as const, value: { sha256: campaign.creativeDigest } }));
  const service = createCampaignService({ ...env, localImage });
  expect(await service.saveLocal({ context, campaign, localState: "paused" })).toMatchObject({ ok: true, value: { localState: "paused", campaign } });
  expect(localImage).toHaveBeenCalledWith({ context, assetId: "workspace-image" }, undefined);
  for (const effect of effects) expect(effect).not.toHaveBeenCalled();
});

it.each(["forbidden", "conflict"] as const)("leaves no local row when the owned-image check returns %s", async code => {
  const env = await fixture();
  const service = createCampaignService({ ...env, async localImage() {
    return code === "forbidden"
      ? { ok: false, error: { code, message: "Asset unavailable in workspace", retryable: false } }
      : { ok: true, value: { sha256: "a".repeat(64) } };
  } });
  expect(await service.saveLocal({ context, campaign, localState: "paused" })).toMatchObject({ ok: false, error: { code } });
  expect(await env.repo.list({ context, query: { limit: 10 } })).toEqual({ ok: true, value: { items: [], cursor: null } });
});
