import { afterEach, beforeEach, expect, it } from "vitest";
import { acceptFormSubmission } from "../index.js";
import type { FormAcceptancePort, FormPublicationPort, FormSubmissionRepoPort } from "../index.js";
import { context, createFixture, publication, receipt } from "./fixtures.js";
import type { Fixture } from "./fixtures.js";

const saved = publication();
const input = { context, submissionId: receipt.submissionId, publicationId: receipt.publicationId };
const accepted = { ok: true, value: { subjectId: "subject-" + receipt.submissionId } };
const capture = { ...input, consent: saved.consent.map(({ wording: _wording, ...item }) => ({ ...item, choice: item.fieldId === "marketing" })) };

let fixture: Fixture;
beforeEach(async () => {
  fixture = createFixture({ kind: "memory" });
  expect(await fixture.service().publish({ context, publication: saved })).toEqual({ ok: true, value: saved });
  await fixture.prepare({ publication: saved, receipt });
});
afterEach(() => fixture.close());

function dependencies() {
  return { submissions: fixture.submissions, publications: fixture.publications, acceptance: fixture.acceptance, unitOfWork: fixture.unitOfWork };
}

it("refuses to accept answers for a different stored form definition", async () => {
  const submissions: FormSubmissionRepoPort = { ...fixture.submissions, async findById(query) {
    const loaded = await fixture.submissions.findById(query);
    return loaded && { ...loaded, formDefinitionId: "different-definition" };
  } };
  expect(await acceptFormSubmission({ ...dependencies(), ...input, submissions })).toEqual({
    ok: false, error: { code: "conflict", message: "Acceptance submission mismatch", retryable: false },
  });
  expect(fixture.captures()).toEqual([]);
});

it("rolls back an acceptance with an invalid subject acknowledgement and retries cleanly", async () => {
  let malformed = true;
  const acceptance: FormAcceptancePort = { async accept(request, options) {
    const result = await fixture.acceptance.accept(request, options);
    return malformed && result.ok ? { ok: true, value: { subjectId: "" } } : result;
  } };
  const request = { ...dependencies(), ...input, acceptance };
  expect(await acceptFormSubmission(request)).toEqual({
    ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false },
  });
  expect(fixture.captures()).toEqual([]);
  malformed = false;
  expect(await acceptFormSubmission(request)).toEqual(accepted);
  expect(fixture.captures()).toEqual([capture]);
});

it("observes an erasure that lands while publication wording is being loaded", async () => {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const publications: FormPublicationPort = { ...fixture.publications, async find(query, options) {
    const result = await fixture.publications.find(query, options);
    entered.resolve();
    await resume.promise;
    return result;
  } };
  const pending = acceptFormSubmission({ ...dependencies(), ...input, publications });
  await entered.promise;
  await fixture.erase({ submissionId: receipt.submissionId });
  resume.resolve();
  expect(await pending).toEqual({
    ok: false, error: { code: "unavailable", message: "Acceptance submission unavailable", retryable: true },
  });
  expect(fixture.captures()).toEqual([]);
});

// Regression: acceptance snapshots validated request IDs before awaiting publication, so a caller edit cannot redirect it to another submission.
it("accepts the original submission when a caller changes the ID during publication lookup", async () => {
  const other = { ...receipt, submissionId: "another-submission", attemptId: "another-attempt" };
  await fixture.prepare({ publication: saved, receipt: other });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const publications: FormPublicationPort = { ...fixture.publications, async find(query, options) {
    const result = await fixture.publications.find(query, options);
    entered.resolve();
    await resume.promise;
    return result;
  } };
  const request = { ...dependencies(), ...input, publications };
  const pending = acceptFormSubmission(request);
  await entered.promise;
  request.submissionId = other.submissionId;
  resume.resolve();
  expect({ outcome: await pending, captures: fixture.captures() }).toEqual({ outcome: accepted, captures: [capture] });
});
