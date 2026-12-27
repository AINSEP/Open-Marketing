/** Answers from a submission that never became a contact, such as a refused one, are tied to a person
 * only by the keyed digest of the email or phone typed into it, which erasure retains. */
import { normalizeEmail, normalizePhoneE164, type IdentifierInput } from '@open-marketing/contacts';
import { idSchema } from '@open-marketing/contracts';
import type { CallContext, Outcome, UnitOfWork } from '@open-marketing/contracts';
import type { FormPublicationPort, UnacceptedSubmissionPort } from '@open-marketing/forms';
import { z } from 'zod';
import { findLeadSubjects } from './lead-identities.js';

type Answers = Readonly<Record<string, unknown>>;

type ContactFields = { emailFieldId?: string; phoneFieldId?: string };
/** Which answers hold the contact details: the field named `email`, else the first email field, and the first phone field. */
export function contactFields(required: { fields: readonly { id: string; type: string }[] }): ContactFields {
    const email = required.fields.find(field => field.id === 'email') ?? required.fields.find(field => field.type === 'email');
    return { emailFieldId: email?.id, phoneFieldId: required.fields.find(field => field.type === 'phone')?.id };
}

/** The identifiers typed into a submission, normalized the way acceptance resolves them. */
export function typedIdentifiers(required: { data: Answers } & ContactFields): IdentifierInput[] {
    const email = normalizeEmail({ raw: z.string().catch('').parse(required.data[required.emailFieldId ?? 'email']) });
    const phone = normalizePhoneE164({ raw: z.string().catch('').parse(required.data[required.phoneFieldId ?? '']) });
    const found: IdentifierInput[] = [];
    if (email.ok) found.push({ kind: 'email', raw: email.value });
    if (phone.ok) found.push({ kind: 'phone', raw: phone.value });
    return found;
}

export function bindSubmissionErasure(required: {
    reads: UnitOfWork; digestKey: Uint8Array; publications: FormPublicationPort; unaccepted: UnacceptedSubmissionPort;
    submissions: { findById(input: { workspaceId: string; id: string }): Promise<{ data: Answers } | null | undefined> };
    blocked(input: { context: CallContext; subjectId: string }): Promise<Outcome<boolean>>;
}) {
    async function subjectsNamed(input: { context: CallContext; data: Answers }): Promise<Outcome<string[]>> {
        const publicationId = idSchema.safeParse(input.data.om_publication);
        let held: ReturnType<typeof contactFields> = {};
        if (publicationId.success) {
            const publication = await required.publications.find({ context: input.context, publicationId: publicationId.data });
            if (!publication.ok) return publication;
            held = contactFields({ fields: publication.value?.fields ?? [] });
        }
        const named: string[] = [];
        for (const identifier of typedIdentifiers({ data: input.data, ...held })) {
            const found = await findLeadSubjects({ context: input.context, identifiers: [identifier], unit: required.reads, digestKey: required.digestKey });
            // A detail two people share names neither, and must not stall every erasure.
            if (!found.ok && found.error.code !== 'conflict') return found;
            if (found.ok) named.push(...found.value);
        }
        return { ok: true, value: named };
    }
    async function purgeIfOf(input: { context: CallContext; subjectId: string; submissionId: string; data: Answers }): Promise<Outcome<void>> {
        const named = await subjectsNamed(input);
        if (!named.ok) return named;
        return named.value.includes(input.subjectId) ? required.unaccepted.purgeSubmission(input) : { ok: true, value: undefined };
    }
    async function purgeAll(input: { context: CallContext; subjectId: string; items: readonly { submissionId: string; answers: Answers }[] }): Promise<Outcome<void>> {
        for (const item of input.items) {
            const purged = await purgeIfOf({ context: input.context, subjectId: input.subjectId, submissionId: item.submissionId, data: item.answers });
            if (!purged.ok) return purged;
        }
        return { ok: true, value: undefined };
    }
    return {
        /** The erasure step: every held submission that never became a contact and names this person. */
        async purgeSubject(input: { context: CallContext; subjectId: string }): Promise<Outcome<void>> {
            let after: string | undefined;
            do {
                const page = await required.unaccepted.unaccepted({ context: input.context, limit: 100, ...(after ? { after } : {}) });
                if (!page.ok) return page;
                const purged = await purgeAll({ ...input, items: page.value });
                if (!purged.ok) return purged;
                after = page.value.length === 100 ? page.value.at(-1)?.submissionId : undefined;
            } while (after);
            return { ok: true, value: undefined };
        },
        /** At refusal, which can come after the erasure step: clear the answers if processing is blocked
         * for anyone they name. */
        async purgeRefused(input: { context: CallContext; submissionId: string }): Promise<Outcome<void>> {
            const submission = await required.submissions.findById({ workspaceId: input.context.scope.workspaceId, id: input.submissionId });
            if (!submission) return { ok: true, value: undefined };
            const named = await subjectsNamed({ context: input.context, data: submission.data });
            if (!named.ok) return named;
            for (const subjectId of named.value) {
                const blocked = await required.blocked({ context: input.context, subjectId });
                if (!blocked.ok) return blocked;
                if (blocked.value) return required.unaccepted.purgeSubmission(input);
            }
            return { ok: true, value: undefined };
        },
    };
}
