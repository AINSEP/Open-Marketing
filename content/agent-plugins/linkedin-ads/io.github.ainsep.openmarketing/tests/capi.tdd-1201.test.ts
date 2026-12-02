import { expect, it } from "vitest";
import { createConversionDelivery } from "../src/capi.js";
import { capiConfiguration, conversionInput, fixture } from "./fixtures.js";

it("rejects an event-purpose mismatch even when its grant matches", async () => {
  const f = fixture();
  const backend = createConversionDelivery({ ...f.dependencies, configuration: capiConfiguration,
    wait: async () => ({ ok: true, value: undefined }),
    authority: { async dispatch() { throw new Error("Unexpected conversion dispatch"); } },
  });
  const input = conversionInput();
  expect(await backend.deliver({ ...input, event: { ...input.event, purpose: "marketing" } })).toEqual({
    ok: false, error: { code: "forbidden", message: "LinkedIn request forbidden", retryable: false },
  });
  expect(f.credentialCalls).toEqual([]);
});

it("leaves delivery status unknown on reconciliation without provider effects", async () => {
  const f = fixture();
  const backend = createConversionDelivery({ ...f.dependencies, configuration: capiConfiguration,
    wait: async () => ({ ok: true, value: undefined }),
    authority: { async dispatch() { throw new Error("Unexpected conversion dispatch"); } },
  });
  expect(await backend.reconcile(conversionInput())).toEqual({ ok: true, value: { status: "unknown" } });
  expect({ credentials: f.credentialCalls, requests: f.calls }).toEqual({ credentials: [], requests: [] });
});
