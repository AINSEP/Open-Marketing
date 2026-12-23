import { describe, expect, it } from "vitest";
import type { CallContext } from "@open-marketing/contracts";
import { pluginConfigurationSchema } from "@open-marketing/contracts";
import { createAdChoiceCapabilities } from "../src/ad-choices.js";
import { createMetaInstagramFetchDispatch } from "../src/index.js";

const binding = { scope: { ownerId: "owner", workspaceId: "workspace" }, accountId: "1234567890", connectionId: "meta-connection" };
const context: CallContext = { scope: binding.scope, principal: { kind: "service", serviceId: "sync" }, correlationId: "sync-1", traceId: "trace-1", runId: "run-1" };
const connection = { connectionId: binding.connectionId, accountId: binding.accountId };
const configuration = pluginConfigurationSchema.parse({ scope: binding.scope, ...connection, pluginDigest: "a".repeat(64), settings: { admitted: false } });

/** The real bounded dispatch, so the request also passes its method and address allow list. */
function harness(required: { response: unknown }) {
  const urls: URL[] = [];
  const methods: (string | undefined)[] = [];
  const fakeFetch: typeof fetch = async (input, options) => {
    urls.push(new URL(String(input))); methods.push(options?.method);
    return new Response(JSON.stringify(required.response), { status: 200 });
  };
  const dispatch = createMetaInstagramFetchDispatch({ fetch: fakeFetch, credentials: { async access() { return { ok: true, value: { accessToken: "fixture-only" } }; } } });
  const handler = createAdChoiceCapabilities({ configured: { ok: true, value: { configuration, dispatch } } })["ad.choices.list.v1"];
  return { handler, urls, methods };
}

describe("Meta names to pick from", () => {
  for (const [kind, edge] of [["audience", "customaudiences"], ["campaign", "campaigns"]] as const) {
    it(`reads the ${kind} names of the bound account with one GET`, async () => {
      const f = harness({ response: { data: [{ id: "201", name: "Spring buyers" }, { id: "202" }, { id: "203", name: "" }], paging: { cursors: { after: "x" } } } });
      expect(await f.handler({ context, connection, input: { kind } })).toEqual({ ok: true, value: {
        items: [{ id: "201", label: "Spring buyers" }, { id: "202", label: "202" }, { id: "203", label: "203" }], hasMore: false } });
      expect(f.methods).toEqual(["GET"]);
      expect(f.urls.map(url => url.pathname.split("/").slice(2))).toEqual([["act_" + binding.accountId, edge]]);
      expect(f.urls[0].searchParams.get("fields")).toBe("id,name");
    });
  }
  it("reports a shortened list without following the next page", async () => {
    const f = harness({ response: { data: [{ id: "201", name: "A" }], paging: { next: "https://graph.facebook.com/next" } } });
    expect(await f.handler({ context, connection, input: { kind: "campaign" } })).toMatchObject({ ok: true, value: { hasMore: true } });
    expect(f.urls).toHaveLength(1);
  });
  it("accepts an empty account and refuses an answer without a list or with a row without an ID", async () => {
    expect(await harness({ response: { data: [] } }).handler({ context, connection, input: { kind: "audience" } }))
      .toEqual({ ok: true, value: { items: [], hasMore: false } });
    for (const response of [{}, { data: [{ name: "No ID" }] }]) {
      expect((await harness({ response }).handler({ context, connection, input: { kind: "audience" } })).ok).toBe(false);
    }
  });
});
