/** ID-only jobs reload immutable wording and live, erasable answers before acceptance. */
import { idSchema, parseBoundary } from "@open-marketing/contracts";
import type { CallContext, CallOptions, Outcome, UnitOfWork } from "@open-marketing/contracts";
import type { FormAcceptancePort, FormPublicationPort, FormSubmissionRepoPort } from "./ports.js";
import { acceptanceData, checkContext, deny, parsePublication, submissionRecordSchema } from "./rules.js";
import { formsBoundary, unwrap } from "./jini.js";

/** Run retry-safe acceptance keyed by submissionId. The supplier owns atomic contact/evidence/visit
 * effects and current withdrawal/suppression checks; captured choices never restore authority.
 * Publication loads before opening the acceptance transaction to avoid a second pool lease.
 * O(b + f) bounded validation, two reloads and one supplier call; no second ledger or outbox.
 * @example acceptFormSubmission({ context, submissionId, publicationId, submissions, publications, acceptance, unitOfWork }); */
export function acceptFormSubmission(required: {
  context: CallContext; submissionId: string; publicationId: string; submissions: FormSubmissionRepoPort;
  publications: FormPublicationPort; acceptance: FormAcceptancePort; unitOfWork: UnitOfWork;
}, optional?: CallOptions): Promise<Outcome<{ subjectId: string }>> {
  return formsBoundary({ work: async () => {
    unwrap({ outcome: checkContext(required, optional) });
    const { context } = required;
    const submissionId = unwrap({ outcome: parseBoundary({ schema: idSchema, input: required.submissionId }) });
    const publicationId = unwrap({ outcome: parseBoundary({ schema: idSchema, input: required.publicationId }) });
    const workspaceId = context.scope.workspaceId;
    const saved = unwrap({ outcome: await required.publications.find({ context, publicationId }, optional) });
    if (!saved) return deny({ code: "unavailable", message: "Acceptance publication unavailable" });
    const publication = unwrap({ outcome: parsePublication({ value: saved, context }) });
    if (publication.publicationId !== publicationId) return deny({ code: "conflict", message: "Acceptance publication mismatch" });
    return required.unitOfWork.transaction({ work: async ({ session }): Promise<Outcome<{ subjectId: string }>> => {
      const savedSubmission = await required.submissions.findById({ workspaceId, id: submissionId });
      if (!savedSubmission) return deny({ code: "unavailable", message: "Acceptance submission unavailable" });
      const submission = unwrap({ outcome: parseBoundary({ schema: submissionRecordSchema, input: savedSubmission }) });
      if (submission.id !== submissionId || submission.workspaceId !== workspaceId || submission.formDefinitionId !== publication.formDefinitionId) return deny({ code: "conflict", message: "Acceptance submission mismatch" });
      const data = unwrap({ outcome: acceptanceData({ publication, data: submission.data }) });
      const result = unwrap({ outcome: await required.acceptance.accept({ context, submissionId, publicationId: publication.publicationId, ...data, session }, optional) });
      const subjectId = unwrap({ outcome: parseBoundary({ schema: idSchema, input: result.subjectId }) });
      return { ok: true, value: { subjectId } };
    } });
  } });
}
