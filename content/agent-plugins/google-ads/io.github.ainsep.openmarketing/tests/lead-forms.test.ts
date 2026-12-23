import { expect, it, vi } from "vitest";
import type { CallContext, PluginCapabilityDependencies } from "@open-marketing/contracts";
import { createCapabilities } from "../src/read-capabilities.ts";

const customerId = "1234567890";
const formId = "900";
const asset = "customers/" + customerId + "/assets/" + formId;
const connection = { connectionId: "connection", accountId: customerId };
const context: CallContext = { scope: { ownerId: "owner", workspaceId: "workspace" },
  principal: { kind: "owner", ownerId: "owner" }, correlationId: "google-leads", traceId: "trace", runId: "run" };
const vendorToken = "fixture-page-token";

function submissionRow({ id, form = asset }: { id: string; form?: string }) {
  return { leadFormSubmissionData: { id, asset: form, resourceName: "customers/" + customerId + "/leadFormSubmissionData/" + id,
    submissionDateTime: "2026-01-05 10:00:00-08:00", leadFormSubmissionFields: [
      { fieldType: "FIRST_NAME", fieldValue: "Fixture" }, { fieldType: "LAST_NAME", fieldValue: "Lead" },
      { fieldType: "EMAIL", fieldValue: "lead@example.invalid" },
    ] } };
}

function fixture({ foreign = false }: { foreign?: boolean } = {}) {
  const fetch = vi.fn<PluginCapabilityDependencies["fetch"]>(async (input, init) => {
    expect(String(input)).toBe("https://googleads.googleapis.com/v26/customers/" + customerId + "/googleAds:search");
    const body = JSON.parse(String(init?.body));
    expect(body).not.toHaveProperty("pageSize");
    if (body.query.includes("FROM customer")) return Response.json({ results: [{ customer: { id: customerId, descriptiveName: "Fixture Shop" } }] });
    if (body.query.includes("FROM asset")) return Response.json({ results: [{ asset: { id: formId, resourceName: asset,
      leadFormAsset: { headline: "Fixture sign-up" } } }] });
    expect(body.query).toContain("FROM lead_form_submission_data WHERE lead_form_submission_data.asset = '" + asset + "'");
    if (body.pageToken) return Response.json({ results: [submissionRow({ id: "last" })] });
    if (foreign) return Response.json({ results: [submissionRow({ id: "foreign", form: asset + "1" })] });
    const results = Array.from({ length: 101 }, (_, index) => submissionRow({ id: String(index) }));
    return Response.json({ results, nextPageToken: vendorToken });
  });
  const reads = createCapabilities({ fetch, configuration: { scope: context.scope, ...connection, pluginDigest: "a".repeat(64), settings: {} },
    credentials: { access: async () => ({ ok: true, value: { accessToken: "fixture-only" } }) },
    clock: { now: () => Date.parse("2026-06-01") }, observer: { observe() {} }, wait: async () => ({ ok: true, value: undefined }) });
  return { reads, fetch };
}

it("lists owned form assets with the ad account as their page", async () => {
  const { reads } = fixture();
  expect(await reads["lead.forms-list.v1"]({ context, connection, input: {} })).toEqual({ ok: true,
    value: { forms: [{ formId, formName: "Fixture sign-up", pageId: customerId, pageName: "Fixture Shop" }], complete: true } });
});

it("preserves all submissions across chunks and forwards Google’s next-page token", async () => {
  const { reads, fetch } = fixture();
  const read = reads["lead.submissions-read.v1"];
  const first = await read({ context, connection, input: { formId } });
  if (!first.ok) throw new Error(first.error.code);
  expect(first.value.submissions).toHaveLength(100);
  expect(first.value.submissions[0]).toMatchObject({ submissionId: "0", submittedAt: Date.parse("2026-01-05T18:00:00Z"),
    consent: "unknown", name: "Fixture Lead", email: "lead@example.invalid" });
  const second = await read({ context, connection, input: { formId, after: first.value.nextCursor } });
  expect(second).toMatchObject({ ok: true, value: { submissions: [{ submissionId: "100" }], nextCursor: vendorToken } });
  expect(await read({ context, connection, input: { formId, after: vendorToken } })).toMatchObject({
    ok: true, value: { submissions: [{ submissionId: "last" }] },
  });
  const body = JSON.parse(String(fetch.mock.lastCall?.[1]?.body));
  expect(body.pageToken).toBe(vendorToken);
});

it("refuses rows for another form and rejects an invalid form ID before search", async () => {
  const { reads, fetch } = fixture({ foreign: true });
  const read = reads["lead.submissions-read.v1"];
  expect(await read({ context, connection, input: { formId: "900'" } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(fetch).not.toHaveBeenCalled();
  expect(await read({ context, connection, input: { formId } })).toMatchObject({ ok: false, error: { code: "forbidden" } });
});

it("reads a vendor page larger than 1 MiB and leaves absent answers out", async () => {
  const rows = Array.from({ length: 3000 }, (_, index) => ({ leadFormSubmissionData: { id: String(index), asset,
    resourceName: "customers/" + customerId + "/leadFormSubmissionData/" + index, submissionDateTime: "2026-01-05 10:00:00-08:00",
    leadFormSubmissionFields: [{ fieldType: "EMAIL", fieldValue: "lead@example.invalid" }, { fieldType: "JOB_TITLE", fieldValue: "x".repeat(400) }] } }));
  const fetch = vi.fn<PluginCapabilityDependencies["fetch"]>(async () => Response.json({ results: rows }));
  const reads = createCapabilities({ fetch, configuration: { scope: context.scope, ...connection, pluginDigest: "a".repeat(64), settings: {} },
    credentials: { access: async () => ({ ok: true, value: { accessToken: "fixture-only" } }) },
    clock: { now: () => Date.parse("2026-06-01") }, observer: { observe() {} }, wait: async () => ({ ok: true, value: undefined }) });
  const page = await reads["lead.submissions-read.v1"]({ context, connection, input: { formId } });
  if (!page.ok) throw new Error(page.error.code);
  expect(page.value.submissions).toHaveLength(100);
  expect(Object.keys(page.value.submissions[0]!).sort()).toEqual(["consent", "email", "submissionId", "submittedAt"]);
});
