import { expect, it } from "vitest";
import { boundInput, translateCampaign } from "../src/campaign-translation.js";
import { translationInput } from "./fixtures.js";

it("uses local calendar days across the Pacific spring DST change", () => {
  const original = translationInput();
  const input = { ...original, campaign: { ...original.campaign, schedule: { ...original.campaign.schedule,
    window: { start: Date.parse("2026-03-07T08:00:00Z"), end: Date.parse("2026-03-09T07:00:00Z") },
  } } };
  const result = translateCampaign(input);
  expect(result.ok && { start: result.value.adGroup.StartDate, end: result.value.adGroup.EndDate, zone: result.value.campaign.TimeZone }).toEqual({
    start: { Year: 2026, Month: 3, Day: 7 }, end: { Year: 2026, Month: 3, Day: 8 }, zone: "PacificTimeUSCanadaTijuana",
  });
});

it("rejects a resolved bid in a different currency", () => {
  const original = translationInput();
  const resolved = { ...original.resolved, maxCpc: { ...original.resolved.maxCpc, currency: "EUR" } };
  expect(translateCampaign({ ...original, resolved })).toEqual({
    ok: false, error: { code: "conflict", message: "Microsoft Ads request conflict", retryable: false },
  });
});

it("recovers from an unserializable input on a subsequent bound snapshot", () => {
  const cyclic: { self?: unknown } = {};
  cyclic.self = cyclic;
  expect(boundInput({ input: cyclic })).toEqual({
    ok: false, error: { code: "invalid_input", message: "Microsoft Ads request invalid_input", retryable: false },
  });
  const input = { facts: { account: "123" } };
  const result = boundInput({ input });
  input.facts.account = "999";
  expect(result).toEqual({ ok: true, value: { facts: { account: "123" } } });
});
