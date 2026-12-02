import { expect, it } from "vitest";
import { translateCampaign } from "../src/campaign-translation.js";
import { launchInput, pausedPlan } from "./fixtures.js";

it("converts mapped budgets and bids with the selected three-digit currency exponent", () => {
  const target = { ...launchInput.target, dailyBudget: { minorUnits: 1001, currency: "KWD" } };
  const resolved = { ...launchInput.resolved as object, currency: "KWD", currencyExponent: 3, unitCost: { minorUnits: 31, currency: "KWD" } };
  expect(translateCampaign({ ...launchInput, target, resolved })).toEqual({ ok: true, value: {
    ...pausedPlan, currency: "KWD",
    campaign: { ...pausedPlan.campaign, daily_spend_cap: 1001000 },
    adGroup: { ...pausedPlan.adGroup, bid_in_micro_currency: 31000 },
  } });
});

it("rejects a resolved Pin bid in the wrong currency", () => {
  const resolved = { ...launchInput.resolved as object, unitCost: { minorUnits: 25, currency: "USD" } };
  expect(translateCampaign({ ...launchInput, resolved })).toEqual({
    ok: false, error: { code: "conflict", message: "Pinterest request conflict", retryable: false },
  });
});

it("refuses a schedule with an inexact Unix-seconds end", () => {
  const schedule = launchInput.campaign.schedule;
  const campaign = { ...launchInput.campaign, schedule: { ...schedule, window: { ...schedule.window, end: schedule.window.end + 1 } } };
  expect(translateCampaign({ ...launchInput, campaign })).toEqual({
    ok: false, error: { code: "not_implemented", message: "Pinterest request not_implemented", retryable: false },
  });
});
