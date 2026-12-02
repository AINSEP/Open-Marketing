import { expect, it } from "vitest";
import { deploymentUnavailable, translateCampaign } from "../src/campaign-translation.js";

const unavailable = { ok: false, error: {
  code: "unavailable",
  message: "Reddit PAUSED deployment unavailable: official v3 create, ownership and readback schemas remain unverified",
  retryable: false,
} };

it("refuses translation without reading caller-asserted evidence", () => {
  const input = {
    get campaign(): never { throw new Error("campaign was read"); },
    get target(): never { throw new Error("target was read"); },
    get resolved(): never { throw new Error("resolved data was read"); },
  };
  expect(translateCampaign(input)).toEqual(unavailable);
});

it("reports the same non-retryable evidence failure on successive calls", () => {
  expect(deploymentUnavailable()).toEqual(unavailable);
  expect(deploymentUnavailable()).toEqual(unavailable);
});
