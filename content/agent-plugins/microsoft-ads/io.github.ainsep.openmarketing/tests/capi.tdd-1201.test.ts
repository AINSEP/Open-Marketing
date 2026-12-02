import { expect, it } from "vitest";
import { createConversionDelivery } from "../src/capi.js";
import { conversionFixture, conversionInput, now } from "./fixtures.js";

it("parks conversion delivery until the goal is two hours old", async () => {
  const f = conversionFixture();
  const conversionConfiguration = { ...f.conversionConfiguration, conversionGoals: {
    purchase: { ...f.conversionConfiguration.conversionGoals.purchase, createdAt: now - 7199999 },
  } };
  const configuration = { ...f.conversionDependencies.configuration, settings: { conversionConfiguration } };
  const backend = createConversionDelivery({ ...f.conversionDependencies, configuration });
  expect(await backend.deliver(conversionInput())).toEqual({
    ok: false, error: { code: "not_implemented", message: "Microsoft Ads request not_implemented", retryable: false },
  });
  expect({ dispatch: f.conversionDispatches, credentials: f.credentials, requests: f.calls }).toEqual({
    dispatch: [], credentials: [], requests: [],
  });
});

it("refuses to re-send a conversion during reconciliation", async () => {
  const f = conversionFixture();
  const backend = createConversionDelivery(f.conversionDependencies);
  expect(await backend.reconcile(conversionInput())).toEqual({ ok: true, value: { status: "unknown" } });
  expect({ dispatch: f.conversionDispatches, credentials: f.credentials, requests: f.calls }).toEqual({
    dispatch: [], credentials: [], requests: [],
  });
});
