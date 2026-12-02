import { expect, it } from "vitest";
import { createCampaignService } from "../index.js";
import type { NeutralCampaignLaunch } from "../index.js";
import { campaignDeploymentReceiptSchema } from "@open-marketing/contracts";
import { context, fixture, flight, revisionDigest, value } from "./fixtures.js";

const shortFlight = {
  window: { start: 1791849600000, end: 1791982800000 },
  timezone: "UTC",
};
const target = {
  pluginId: "fixture", connectionId: "connection", accountId: "account",
  dailyBudget: { minorUnits: 725, currency: "USD" },
  expectedExposure: { minorUnits: 1450, currency: "USD" },
};
const plan: NeutralCampaignLaunch = {
  schemaVersion: 2, operationId: "neutral-flight", name: "Traffic", objective: "traffic",
  schedule: shortFlight, audience: { countries: ["US"] },
  ads: [{ creativeId: "creative-1", destinationUrl: "https://example.test/landing" }],
  creativeDigest: revisionDigest, targets: [target],
};

it("retains separate USD and JPY daily budgets and flight totals in a saved plan", async () => {
  const { service } = await fixture();
  const yenTarget = {
    ...target, accountId: "japan",
    dailyBudget: { minorUnits: 900, currency: "JPY" },
    expectedExposure: { minorUnits: 1800, currency: "JPY" },
  };
  const saved = value({ outcome: await service.saveLocal({ context, campaign: { ...plan, targets: [target, yenTarget] } }) });
  const read = value({ outcome: await service.getLocal({ context, campaignId: saved.campaignId }) });

  expect(read?.campaign.schedule).toEqual(shortFlight);
  expect(read?.campaign.targets).toEqual([target, yenTarget]);
});

it("rejects a flight total denominated in a different currency from its daily budget", async () => {
  const { service } = await fixture();
  const campaign = { ...plan, targets: [{ ...target, expectedExposure: { minorUnits: 1450, currency: "EUR" } }] };

  expect(await service.saveLocal({ context, campaign })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
});

it("rejects an unrepresentable flight total even when the daily budget fits", async () => {
  const { service } = await fixture();
  const campaign = {
    ...plan, targets: [{
      ...target,
      dailyBudget: { minorUnits: 2 ** 52, currency: "USD" },
      expectedExposure: { minorUnits: 2 ** 53, currency: "USD" },
    }],
  };

  expect(await service.saveLocal({ context, campaign })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
});

it("carries the full 37-hour flight estimate into the exact launch operation without changing currency", async () => {
  const env = await fixture();
  const { campaignId } = value({ outcome: await env.service.createPaused({ context, draft: env.draft }) });
  const proposedFlight = { ...shortFlight, expectedExposure: { minorUnits: 1800, currency: "JPY" } };
  const proposal = value({ outcome: await env.service.proposeLaunch({ context, campaignId, flight: proposedFlight }) });

  expect(proposal.operations).toHaveLength(1);
  expect(proposal.operations[0].moneyExposure).toEqual({ amount: { minorUnits: 1800, currency: "JPY" }, window: shortFlight.window });
  expect(value({ outcome: await env.jobs.get({ context, operationId: proposal.operations[0].operationId }) })).toBeNull();
});

it("refuses an activation field on paused creation before recording a job", async () => {
  const env = await fixture();
  const draft = { ...env.draft, desiredState: "active" };

  expect(await env.service.createPaused({ context, draft })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(value({ outcome: await env.jobs.get({ context, operationId: draft.operationId }) })).toBeNull();
  expect(env.audit.entries({})).toEqual([]);
});

it("keeps an active vendor hierarchy out of the paused deployment state", async () => {
  const env = await fixture();
  const service = createCampaignService({
    ...env, capabilities: {
      ...env.capabilities,
      async readState(input, options) {
        const read = await env.capabilities.readState(input, options);
        if (!read.ok) return read;
        const hierarchy = read.value.hierarchy.map(entity => ({ ...entity, state: "active" as const }));
        return { ok: true, value: { ...read.value, hierarchy, state: { ...read.value.state, state: "active" } } };
      },
    },
  });
  const { campaignId } = value({ outcome: await service.createPaused({ context, draft: env.draft }) });
  const stored = value({ outcome: await env.repo.get({ context, campaignId }) });

  expect(stored?.receipt).toEqual({ campaignId, desiredState: "paused", observedState: "unknown" });
  expect(stored?.observation?.state).toBe("active");
  expect(await service.proposeLaunch({ context, campaignId, flight })).toMatchObject({ ok: false, error: { code: "conflict" } });
});

it("retains entity references on an uncertain paused vendor receipt", () => {
  const receipt = campaignDeploymentReceiptSchema.parse({
    status: "unknown", state: "paused", entityIds: ["vendor-campaign"],
    references: { campaign: "vendor-campaign" },
  });

  expect(receipt).toEqual({
    status: "unknown", state: "paused", entityIds: ["vendor-campaign"],
    references: { campaign: "vendor-campaign" },
  });
  expect(campaignDeploymentReceiptSchema.safeParse({ ...receipt, state: "active" }).success).toBe(false);
});

it("audits partially successful creation as unknown until paused readback is complete", async () => {
  const env = await fixture({ creation: "partial" });
  const { operationId, accountId, connectionId } = env.draft;
  const { campaignId } = value({ outcome: await env.service.createPaused({ context, draft: env.draft }) });
  const jobKey = { context, operationId };
  const partial = value({ outcome: await env.capabilities.readState({ ...jobKey, campaignId, accountId, connectionId }) });

  expect(partial.state.state).toBe("paused");
  expect(value({ outcome: await env.jobs.get(jobKey) })?.status).toBe("unknown");
  expect(env.audit.entries({}).map(entry => entry.outcome)).toEqual(["unknown"]);

  env.setTime({ now: 901 });
  value({ outcome: env.capabilities.setReadback({ context, readback: { ...partial, complete: true } }) });
  expect(value({ outcome: await env.service.reconcile(jobKey) }).status).toBe("submitted");
  expect(env.audit.entries({}).map(entry => entry.outcome)).toEqual(["unknown", "reconciled:submitted"]);
});

// Regression: a campaign-only readback stays partial even when the vendor marks it complete; creation needs ad-set and ad evidence.
it("keeps a campaign-only readback partial even when the vendor marks it complete", async () => {
  const env = await fixture({ creation: "partial" });
  const { operationId, accountId, connectionId } = env.draft;
  const { campaignId } = value({ outcome: await env.service.createPaused({ context, draft: env.draft }) });
  const readback = value({ outcome: await env.capabilities.readState({ context, operationId, campaignId, accountId, connectionId }) });

  env.setTime({ now: 901 });
  value({ outcome: env.capabilities.setReadback({
    context, readback: { ...readback, complete: true, hierarchy: [{ entityId: campaignId, state: "paused" }] },
  }) });

  expect(value({ outcome: await env.service.reconcile({ context, operationId }) }).status).toBe("unknown");
  expect(value({ outcome: await env.repo.get({ context, campaignId }) })?.receipt.observedState).toBe("unknown");
});
