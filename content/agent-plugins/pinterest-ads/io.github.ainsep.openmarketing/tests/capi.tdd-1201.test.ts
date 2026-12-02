import { expect, it } from "vitest";
import { createPinterestCapiBackend } from "../src/capi.js";
import { capiConfiguration, capiFixture, conversionRequest } from "./fixtures.js";

it("rejects an event with subsecond occurrence rather than rounding it", async () => {
  const f = capiFixture();
  const backend = createPinterestCapiBackend({ ...f.dependencies, configuration: capiConfiguration,
    authority: { async dispatch() { throw new Error("Unexpected conversion handoff"); } },
  });
  const event = { ...conversionRequest.event, occurredAt: conversionRequest.event.occurredAt + 1 };
  expect(await backend.deliver({ ...conversionRequest, event })).toEqual({
    ok: false, error: { code: "not_implemented", message: "Pinterest request not_implemented", retryable: false },
  });
  expect(f.calls).toEqual([]);
});

it("cannot acknowledge a processed receipt sent under an unexpected HTTP status", async () => {
  const expectedUrl = "https://api.pinterest.com/v5/ad_accounts/123/events";
  const f = capiFixture({ response: () => Response.json({ num_events_received: 1, num_events_processed: 1, events: [{ status: "processed" }] }, { status: 201 }) });
  const backend = createPinterestCapiBackend({ ...f.dependencies, configuration: capiConfiguration,
    authority: { async dispatch(input) {
      if (input.deliveryId !== conversionRequest.deliveryId || input.payload.data[0].event_id !== conversionRequest.event.eventId) {
        throw new Error("Unexpected conversion handoff");
      }
      return input.execute({ isCurrent: () => true });
    } },
    fetch: async (url, init) => {
      if (String(url) !== expectedUrl || init?.method !== "POST") throw new Error("Unexpected Pinterest request");
      return f.dependencies.fetch(url, init);
    },
  });
  expect(await backend.deliver(conversionRequest)).toEqual({ ok: true, value: { status: "unknown" } });
  expect(f.calls.map(({ url, init }) => [url, init.method])).toEqual([[expectedUrl, "POST"]]);
});
