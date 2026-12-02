import { expect, it } from "vitest";
import { expectTypeOf } from "vitest";
import type { RedditCredentialPort, RedditDependencies } from "../src/ports.js";
import { createRedditAdsAdapter } from "../src/transport.js";
import { businessId, businessPage, fixture, invocation } from "./fixtures.js";

it("binds the credential port to the configured connection and account", async () => {
  expectTypeOf<Parameters<RedditCredentialPort["access"]>[0]>().toEqualTypeOf<{ connectionId: string; accountId: string | null }>();
  const f = fixture();
  const dependencies: RedditDependencies = {
    ...f.dependencies,
    credentials: { async access({ connectionId, accountId }) {
      if (connectionId !== "connection" || accountId !== "a2_fixture") {
        return { ok: false, error: { code: "forbidden", message: "Unexpected credential binding", retryable: false } };
      }
      return { ok: true, value: { accessToken: "fixture-token" } };
    } },
    fetch: async (url, init) => {
      if (String(url) !== "https://ads-api.reddit.com/api/v3/me/businesses?page.size=100" ||
          init?.method !== "GET" || new Headers(init?.headers).get("Authorization") !== "Bearer fixture-token") {
        throw new Error("Unexpected Reddit provider request");
      }
      return Response.json(businessPage);
    },
  };
  expect(await createRedditAdsAdapter(dependencies).invoke(invocation())).toEqual({ ok: true, value: {
    operationId: "operation", status: "succeeded", observedState: "unknown",
    data: { businesses: [{ id: businessId, name: "Fixture business" }], nextPageToken: null, incomplete: false },
  } });
});
