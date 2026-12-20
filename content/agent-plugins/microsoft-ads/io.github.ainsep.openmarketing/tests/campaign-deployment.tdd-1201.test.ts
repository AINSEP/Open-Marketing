import { expect, it } from "vitest";
import { readCampaignDeployment } from "../src/campaign-deployment.js";
import { deploymentFixture } from "./fixtures.js";

it("returns a parked readback refusal for valid saved references without I/O", async () => {
  const f = deploymentFixture();
  const references = { campaign: "1001" };
  expect(await readCampaignDeployment({ ...f.input, references })).toEqual({
    ok: false, error: { code: "not_implemented", message: "Microsoft Ads request not_implemented", retryable: false },
  });
  expect({ references, credentials: f.credentials, requests: f.calls }).toEqual({
    references: { campaign: "1001" }, credentials: [], requests: [],
  });
});
