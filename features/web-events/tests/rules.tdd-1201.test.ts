import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { destinationIdentity, mapTouch, storedEvent } from "../src/rules.js";
import { destinationUrl, event } from "./fixtures.js";

it("stores a sanitized website-conversion pair only in the mutable touch", () => {
  const landing = event({ properties: { linkId: "link", gclid: "g-mark", pageUrl: destinationUrl + "?email=private#secret", client_user_agent: "fixture/1" } });
  expect(mapTouch({ event: landing, touchId: "touch" })).toEqual({
    touchId: "touch", eventId: "event", occurredAt: 100, linkId: "link", campaignId: null,
    clickIdentifiers: { gclid: "g-mark", client_user_agent: "fixture/1", event_source_url: destinationUrl },
  });
  expect(storedEvent({ event: landing, receivedAt: 80, cursor: 1 })).toEqual({
    ...landing, receivedAt: 80, cursor: 1,
    properties: { linkId: "link", destinationId: createHash("sha256").update(destinationUrl).digest("hex") },
  });
});

it("derives the same destination identity across seeded query and fragment changes", () => {
  const expected = createHash("sha256").update(destinationUrl).digest("hex");
  let seed = 1201;
  for (let index = 0; index < 64; index += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const url = destinationUrl + "?attempt=" + seed + "#step-" + index;
    expect(destinationIdentity({ destinationUrl: url })).toEqual({ ok: true, value: expected });
  }
});
