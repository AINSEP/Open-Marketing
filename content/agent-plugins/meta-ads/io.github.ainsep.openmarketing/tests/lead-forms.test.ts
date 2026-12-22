import { expect, it } from "vitest";
import { pluginConfigurationSchema, type CallContext, type PluginCapabilityDependencies } from "@open-marketing/contracts";
import { createCapabilities } from "../src/index.js";

const scope = { ownerId: "owner", workspaceId: "workspace" };
const context: CallContext = { scope, principal: { kind: "service", serviceId: "leads" }, correlationId: "leads-1", traceId: "trace-1", runId: "run-1" };
const connection = { connectionId: "meta-connection", accountId: "123" };
const configuration = pluginConfigurationSchema.parse({ scope, ...connection, pluginDigest: "a".repeat(64), settings: {} });

function fixture({ respond }: { respond: (required: { path: string }) => { status?: number; body: unknown } }) {
  const calls: { path: string; token: string }[] = [];
  const fetchFake: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    expect(options?.method).toBe("GET");
    expect(url.searchParams.has("access_token")).toBe(false);
    const path = url.pathname.replace("/v26.0/", "");
    calls.push({ path, token: new Headers(options?.headers).get("Authorization") ?? "" });
    const { status = 200, body } = respond({ path });
    return new Response(JSON.stringify(body), { status });
  };
  const dependencies = { configuration, fetch: fetchFake, clock: { now: () => 0 }, observer: { observe() {} }, wait: async () => {},
    credentials: { access: async () => ({ ok: true, value: { accessToken: "user-token" } }) } } as unknown as PluginCapabilityDependencies;
  return { capabilities: createCapabilities(dependencies), calls };
}

it("lists each page's forms with that page's own token and reports a refused page as incomplete", async () => {
  const { capabilities, calls } = fixture({ respond: ({ path }) => {
    if (path === "me/accounts") return { body: { data: [{ id: "10", name: "Shop", access_token: "page-token" }, { id: "11", name: "Other", access_token: "other-token" }] } };
    if (path === "10/leadgen_forms") return { body: { data: [{ id: "900", name: "Spring offer", status: "ACTIVE" }] } };
    return { status: 403, body: { error: { message: "no access", code: 200 } } };
  } });
  const result = await capabilities["lead.forms-list.v1"]!({ context, connection, input: {} });
  expect(result).toEqual({ ok: true, value: { complete: false, forms: [{ formId: "900", formName: "Spring offer", pageId: "10", pageName: "Shop", status: "ACTIVE" }] } });
  expect(calls.map(call => call.token)).toEqual(["Bearer user-token", "Bearer page-token", "Bearer other-token"]);
  expect(JSON.stringify(result)).not.toContain("token");
});

it("names the missing permissions when Meta refuses for lack of them", async () => {
  const { capabilities } = fixture({ respond: () => ({ status: 403, body: { error: { message: "(#200) Permissions error", code: 200 } } }) });
  const result = await capabilities["lead.submissions-read.v1"]!({ context, connection, input: { formId: "900" } });
  expect(result).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("leads_retrieval and pages_manage_ads") } });
});

it("reads one page of submissions and takes consent only from the form's own boxes", async () => {
  const lead = ({ id, extra }: { id: string; extra: object }) => ({ id, created_time: "2026-03-08T10:00:00+0000", ...extra });
  const { capabilities } = fixture({ respond: () => ({ body: { paging: { next: "https://graph.facebook.com/next", cursors: { after: "cursor-2" } }, data: [
    lead({ id: "1", extra: { field_data: [{ name: "first_name", values: ["Ada"] }, { name: "last_name", values: ["Example"] }, { name: "email", values: ["ada@example.test"] }],
      custom_disclaimer_responses: [{ checkbox_key: "a", is_checked: "1" }] } }),
    lead({ id: "2", extra: { field_data: [{ name: "phone_number", values: ["+15555550100"] }], custom_disclaimer_responses: [{ checkbox_key: "a", is_checked: "" }] } }),
    lead({ id: "3", extra: {} }),
  ] } }) });
  const result = await capabilities["lead.submissions-read.v1"]!({ context, connection, input: { formId: "900" } });
  const submittedAt = Date.parse("2026-03-08T10:00:00Z");
  expect(result).toEqual({ ok: true, value: { nextCursor: "cursor-2", submissions: [
    { submissionId: "1", submittedAt, consent: "reported_granted", name: "Ada Example", email: "ada@example.test" },
    { submissionId: "2", submittedAt, consent: "not_granted", phone: "+15555550100" },
    { submissionId: "3", submittedAt, consent: "unknown" },
  ] } });
});
