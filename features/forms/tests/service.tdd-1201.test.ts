import { afterEach, beforeEach, expect, it } from "vitest";
import type { FormPublicationPort, FormSubmissionRepoPort } from "../index.js";
import { body, context, createFixture, otherContext, publication, receipt } from "./fixtures.js";
import type { Fixture } from "./fixtures.js";

const saved = publication();
const submitInput = { context, slug: saved.slug, publicationId: saved.publicationId, attemptId: receipt.attemptId, body };

let fixture: Fixture;
beforeEach(async () => {
  fixture = createFixture({ kind: "memory" });
  expect(await fixture.service().publish({ context, publication: saved })).toEqual({ ok: true, value: saved });
});
afterEach(() => fixture.close());

it("refuses a different publication version returned for the same public slug", async () => {
  const newer = publication({ version: 2, publicationId: "publication-two" });
  expect(await fixture.service().publish({ context, publication: newer })).toEqual({ ok: true, value: newer });
  const publications: FormPublicationPort = { ...fixture.publications, find(query, options) {
    return fixture.publications.find({ ...query, publicationId: newer.publicationId }, options);
  } };
  expect(await fixture.service({ publications }).submitPublic(submitInput)).toEqual({
    ok: false, error: { code: "conflict", message: "Publication identity mismatch", retryable: false },
  });
  expect(fixture.jobRecords()).toEqual([]);
});

it("refuses hosted form HTML returned for a different slug", async () => {
  const publications: FormPublicationPort = { ...fixture.publications, findBySlug(query, options) {
    return fixture.publications.findBySlug({ ...query, slug: saved.slug }, options);
  } };
  expect(await fixture.service({ publications }).renderHostedForm({ context, slug: "different-slug" })).toEqual({
    ok: false, error: { code: "conflict", message: "Publication slug mismatch", retryable: false },
  });
});

it("filters out a submission returned for another workspace even when its publication matches", async () => {
  await fixture.prepare({ publication: saved, receipt });
  const row = await fixture.submissions.findById({ workspaceId: context.scope.workspaceId, id: receipt.submissionId });
  if (!row) throw new Error("Missing list fixture");
  const foreign = { ...row, workspaceId: otherContext.scope.workspaceId, id: "foreign-submission" };
  const submissions: FormSubmissionRepoPort = { ...fixture.submissions, async listByDefinition(query, options) {
    const page = await fixture.submissions.listByDefinition(query, options);
    return { items: [...page.items, foreign], nextCursor: foreign.id };
  } };
  expect(await fixture.service({ submissions }).listSubmissions({ context, publicationId: saved.publicationId, page: { limit: 2 } }))
    .toEqual({ ok: true, value: { items: [row], cursor: foreign.id } });
});

it("rejects an injected submission page that exceeds the requested limit", async () => {
  const second = { ...receipt, submissionId: "another-submission" };
  await fixture.prepare({ publication: saved, receipt });
  await fixture.prepare({ publication: saved, receipt: second });
  const submissions: FormSubmissionRepoPort = { ...fixture.submissions, listByDefinition(query, options) {
    return fixture.submissions.listByDefinition({ ...query, limit: query.limit + 1 }, options);
  } };
  expect(await fixture.service({ submissions }).listSubmissions({ context, publicationId: saved.publicationId, page: { limit: 1 } }))
    .toEqual({ ok: false, error: { code: "unavailable", message: "Submission page exceeds limit", retryable: true } });
});
