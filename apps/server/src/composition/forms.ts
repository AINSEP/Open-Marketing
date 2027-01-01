import { observeFailureCause } from '../failure-detail.js';
/** Real Jini forms + one ID-only OM jobs outbox. All adapters share the checked kernel. */
import { createHash } from 'node:crypto';
import { formDefinitionRepoFor, formSubmissionRepoFor } from '@jini-ai/cms/forms/sql';
import { z } from 'zod';
import type { CallContext, ClockPort, IdPort, ObserverPort, Outcome, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { epochSchema, idSchema, parseCampaignKey } from '@open-marketing/contracts';
import { acceptFormSubmission, createFormsService, createSqlFormsStorage, type FormAcceptancePort, type FormPublication } from '@open-marketing/forms';
import { createSqlJobRepo } from '@open-marketing/jobs';
import { createLeadsService, createSqlLeadsRepo, type LeadAttribution, type LeadsService } from '@open-marketing/leads';
import { leadAlertJob } from '../alerts/new-lead.js';
import { createSqlMetricsRepo } from '@open-marketing/measure';
import type { AttributionTouch } from '@open-marketing/web-events';
import { bindIdentity, processingAllowed } from './identity.js';
import type { bindServerDatabase } from './database.js';
import { findLeadSubjects } from './lead-identities.js';
import { bindSubmissionErasure, contactFields, typedIdentifiers } from './forms-erasure.js';
import { localFailure } from './local-auth.js';
import type { createSubjectLane } from './subject-lane.js';

/** Fixed bounded local retry policy; no provider operation or second queue exists. */
export const formRetryPolicy = { maxAttempts: 5, baseDelayMs: 1000, maxDelayMs: 10000, leaseMs: 30000 };
/** Canonical ID-only job digest; property insertion order cannot change retry identity. */
export function formJobDigest(required: { publicationId: string; submissionId: string }): string {
    return createHash('sha256').update(JSON.stringify([required.publicationId, required.submissionId])).digest('hex');
}
function value<T>(required: { result: Outcome<T> }): T {
    if (!required.result.ok) throw new Error('Local forms composition unavailable');
    return required.result.value;
}
/** Capture consent and an optional visit in the acceptance transaction. Deterministic evidence IDs
 * allow replay without new authority; <=20 fields retain their original capture time. */
async function captureAcceptanceEvidence(required: {
    input: Parameters<FormAcceptancePort['accept']>[0]; subjectId: string; capturedAt: number; hasEmail: boolean; hasPhone: boolean;
    identity: ReturnType<typeof bindIdentity>;
}): Promise<Outcome<void>> {
    const captures = required.input.consent.flatMap(item => {
        const email = item.purpose === 'marketing_email';
        const phone = item.purpose === 'marketing_sms' || (!email && item.purpose === `marketing_${item.target}`);
        if ((phone && !required.hasPhone) || (email && !required.hasEmail)) return [];
        return [{ item, scope: email || phone ? 'channel' as const : 'destination' as const }];
    });
    for (const { item, scope } of captures) {
        const choice = item.choice ? { kind: 'consent', status: 'granted' } as const : { kind: 'withdrawal', status: 'withdrawn' } as const;
        const id = createHash('sha256').update(JSON.stringify([required.input.context.scope.workspaceId, required.input.submissionId, item.fieldId])).digest('hex');
        const result = await required.identity.policy.appendEvidence({ context: required.input.context, evidence: {
            id, scope: required.input.context.scope, subjectId: required.subjectId, sourceId: required.input.submissionId,
            recordedAt: required.capturedAt, kind: choice.kind,
            consent: { scope,
                target: item.target, purpose: item.purpose, topic: item.topic, wordingVersion: item.wordingVersion, wordingDigest: item.wordingDigest,
                status: choice.status, start: required.capturedAt, end: Number.MAX_SAFE_INTEGER },
        } });
        if (!result.ok) return result;
    }
    if (!required.input.visitToken) return { ok: true, value: undefined };
    const bound = await required.identity.webEvents.bindVisitor({ context: required.input.context, visitToken: required.input.visitToken, subjectId: required.subjectId });
    return bound.ok ? { ok: true, value: undefined } : bound;
}

/** Select the first projected paid claim in newest-first repository order; a page without
 * one stays unattributed. O(n) time, O(1) space, n <=100. */
export function latestPaidTouch(required: { touches: readonly AttributionTouch[] }): LeadAttribution {
    for (const touch of required.touches) {
        const campaign = parseCampaignKey({ value: touch.campaignId });
        if (campaign.ok) return { campaign: campaign.value, ...(touch.adId ? { adId: touch.adId } : {}), touchId: touch.touchId, touchedAt: touch.occurredAt, modelVersion: 'last_paid_touch_30d.v1' };
    }
    return { campaign: null, touchId: null, touchedAt: null, modelVersion: 'last_paid_touch_30d.v1' };
}

/** Preserve the enquiry even when attribution evidence is unavailable. Only capture failure
 * rolls back acceptance; every adapter borrows the submission session. One <=100-touch read. */
async function captureFormLead(required: {
    request: Parameters<FormAcceptancePort['accept']>[0] & { session: SqlSession };
    identity: ReturnType<typeof bindIdentity>; subjectId: string; capturedAt: number; clock: ClockPort; ids: IdPort;
}) {
    const { request, capturedAt } = required;
    const touches = await required.identity.webEvents.touchesFor({ context: request.context, subjectId: required.subjectId,
        window: { start: Math.max(0, capturedAt - 30 * 86400000), end: capturedAt + 1 }, limit: 100 });
    return captureLeadWithAlert({ ...required, session: request.session, capture: {
        context: request.context, subjectId: required.subjectId, source: { kind: 'form', ref: request.submissionId },
        occurredAt: capturedAt, attribution: latestPaidTouch({ touches: touches.ok ? touches.value : [] }),
    } });
}

/** Persist the lead and its local notice intent in the caller's existing transaction. */
export async function captureLeadWithAlert(required: { session: SqlSession; clock: ClockPort; ids: IdPort;
    capture: Parameters<LeadsService['capture']>[0] }, options?: Parameters<LeadsService['capture']>[1]) {
    const { session, clock, ids, capture } = required;
    const leads = createLeadsService({ repo: createSqlLeadsRepo({ unitOfWork: session }), clock, ids });
    const saved = await leads.capture(capture, options);
    if (!saved.ok || saved.value.erased) return saved;
    const repo = createSqlJobRepo({ database: session, clock, ids, retryPolicy: formRetryPolicy });
    const { context } = capture;
    const queued = await repo.enqueue({ context, job: leadAlertJob({ context, leadId: saved.value.leadId }) }, options);
    return queued.ok ? saved : queued;
}

/** Inert binding: Jini joins the shared kernel; enqueue/contact/evidence/visit use caller sessions.
 * Worker registration/scheduling is separate. No answer is copied into a job/event envelope.
 * @example bindForms({ database, clock, ids, observer, digestKey, tokens, subjectLane });
 * @complexity Fixed reloads + bounded contacts/consent work, all writes atomic. */
export function bindForms(required: {
    database: ReturnType<typeof bindServerDatabase>; clock: ClockPort; ids: IdPort; observer: ObserverPort;
    digestKey: Uint8Array; tokens: Parameters<typeof bindIdentity>[0]['tokens'];
    subjectLane: ReturnType<typeof createSubjectLane>;
}) {
    const tables = { definitions: 'om_form_definitions', submissions: 'om_form_submissions' };
    const definitions = formDefinitionRepoFor({ kernel: required.database.kernel, tables });
    const submissions = formSubmissionRepoFor({ kernel: required.database.kernel, tables });
    const storage = createSqlFormsStorage({ unitOfWork: required.database.unit });
    const acceptance: FormAcceptancePort = { async accept() { return localFailure({ code: 'forbidden', message: 'Use the subject-serialized acceptance entry point' }); } };
    type Held = { subjectIds: readonly string[] } & ReturnType<typeof contactFields>;
    function acceptanceFor(held: Held): FormAcceptancePort { return { async accept(input) {
        if (!input.session) return localFailure({ message: 'Acceptance requires the submission transaction' });
        const joined = createSqlFormsStorage({ unitOfWork: input.session });
        const prior = await joined.subjects.find({ context: input.context, submissionId: input.submissionId, session: input.session });
        if (!prior.ok) return prior;
        if (prior.value) return { ok: true, value: { subjectId: prior.value.subjectId } };
        return acceptNew({ input: { ...input, session: input.session }, joined, ...held });
    } }; }
    /** Resolve both captured identifiers to canonical roots for the lane and its transaction recheck. */
    async function existing(input: { context: CallContext; data: Record<string, unknown>; publicationId: string; unit: UnitOfWork } & ReturnType<typeof contactFields>) {
        z.object({ om_publication: z.literal(input.publicationId) }).parse(input.data);
        // A form may ask for an email, a phone or both; the contact is resolved from whichever was given.
        const identifiers = typedIdentifiers(input);
        const subjects = await findLeadSubjects({ ...input, identifiers, digestKey: required.digestKey });
        return subjects.ok ? { ok: true as const, value: { identifiers, subjectIds: subjects.value } } : subjects;
    }
    async function acceptNew(input: { input: Parameters<FormAcceptancePort['accept']>[0] & { session: SqlSession }; joined: ReturnType<typeof createSqlFormsStorage> } & Held): Promise<Outcome<{ subjectId: string }>> {
        const request = input.input;
        const identity = bindIdentity({ ...required, unit: request.session }, { observedCampaigns: {
            observed: (i, o) => createSqlMetricsRepo({ database: request.session }).observedCampaigns(i, o),
        } });
        const submission = await submissions.findById({ workspaceId: request.context.scope.workspaceId, id: request.submissionId });
        if (!submission) return localFailure({ message: 'Acceptance submission unavailable' });
        const current = await existing({ ...request, data: submission.data, emailFieldId: input.emailFieldId, phoneFieldId: input.phoneFieldId, unit: request.session });
        if (!current.ok) return current;
        if (current.value.subjectIds.some(id => !input.subjectIds.includes(id))) return localFailure({ code: 'conflict', message: 'Acceptance identity changed' });
        const capturedAt = epochSchema.parse(Date.parse(submission.submittedAt));
        const subject = await identity.contacts.upsert({ context: request.context, identifiers: current.value.identifiers });
        if (!subject.ok) return subject;
        const allowed = await processingAllowed({ policy: identity.policy, context: request.context, subjectId: subject.value.subjectId });
        if (!allowed.ok) return allowed;
        if (!allowed.value) return localFailure({ code: 'forbidden', message: 'Subject processing blocked' });
        const captured = await captureAcceptanceEvidence({ input: request, subjectId: subject.value.subjectId, capturedAt, identity,
            hasEmail: current.value.identifiers.some(item => item.kind === 'email'),
            hasPhone: current.value.identifiers.some(item => item.kind === 'phone') });
        if (!captured.ok) return captured;
        const lead = await captureFormLead({ request, identity, subjectId: subject.value.subjectId, capturedAt, clock: required.clock, ids: required.ids });
        if (!lead.ok) return lead;
        const receipt = await input.joined.subjects.append({ context: request.context, session: request.session,
            receipt: { submissionId: request.submissionId, publicationId: request.publicationId, subjectId: subject.value.subjectId, acceptedAt: capturedAt } });
        return receipt.ok ? { ok: true, value: { subjectId: receipt.value.subjectId } } : receipt;
    }
    const forms = createFormsService({ definitions, submissions, ...storage, acceptance, unitOfWork: required.database.unit, clock: required.clock, ids: required.ids, crypto: globalThis.crypto,
        jobs: { async enqueue(input) {
            const repo = createSqlJobRepo({ database: input.session, clock: required.clock, ids: required.ids, retryPolicy: formRetryPolicy });
            const payload = { submissionId: input.submissionId, publicationId: input.publicationId };
            const result = await repo.enqueue({ context: input.context, job: { handler: 'forms.accept', operationId: input.submissionId,
                idempotencyKey: input.submissionId, argumentsDigest: formJobDigest(payload), payload } });
            return result.ok ? { ok: true, value: { jobId: result.value.jobId } } : result;
        } } });
    /** Resolve outside SQLite, acquire the lane, then recheck inside acceptance. Retry identity drift once. */
    async function acceptOnce(input: { context: CallContext; submissionId: string; publicationId: string }): Promise<Outcome<{ subjectId: string }>> {
        const submission = await submissions.findById({ workspaceId: input.context.scope.workspaceId, id: input.submissionId });
        if (!submission) return localFailure<{ subjectId: string }>({ message: 'Acceptance submission unavailable' });
        const publication = await storage.publications.find(input);
        if (!publication.ok) return publication;
        if (!publication.value) return localFailure({ message: 'Acceptance publication unavailable' });
        const fields = contactFields({ fields: publication.value.fields });
        const found = await existing({ ...input, data: submission.data, ...fields, unit: required.database.reads });
        if (!found.ok) return found;
        return required.subjectLane.run({ context: input.context, subjectIds: found.value.subjectIds, work: held =>
            acceptFormSubmission({ ...input, submissions, publications: storage.publications, acceptance: acceptanceFor({ ...held, ...fields }), unitOfWork: required.database.unit }) });
    }
    const leads = createLeadsService({ repo: createSqlLeadsRepo({ unitOfWork: required.database.unit }), clock: required.clock, ids: required.ids });
    const { policy } = bindIdentity({ ...required, unit: required.database.unit });
    const erasure = bindSubmissionErasure({ reads: required.database.reads, digestKey: required.digestKey, publications: storage.publications,
        unaccepted: storage.unaccepted, submissions, async blocked(input) {
            const allowed = await processingAllowed({ ...input, policy });
            return allowed.ok ? { ok: true, value: !allowed.value } : allowed;
        } });
    /** A person's form answers: those accepted for them, and any other submission that names them. */
    const subjects: typeof storage.subjects = { ...storage.subjects, async purgeSubject(input, optional) {
        const accepted = await storage.subjects.purgeSubject(input, optional);
        return accepted.ok ? erasure.purgeSubject(input) : accepted;
    } };
    return { forms, leads, ...storage, subjects, definitions, submissions, acceptance, async accept(input: Parameters<typeof acceptOnce>[0]) {
        try {
            input = structuredClone(input);
            const first = await acceptOnce(input);
            const result = !first.ok && first.error.code === 'conflict' ? await acceptOnce(input) : first;
            if (result.ok || result.error.code !== 'forbidden') return result;
            // Unavailable retries the job, so refused answers are not left behind.
            const erased = await erasure.purgeRefused(input);
            return erased.ok ? result : localFailure<{ subjectId: string }>({ message: 'Refused answers not yet erased' });
        } catch (error) {
            observeFailureCause({ observer: required.observer, context: input.context, operation: 'server.forms.accept', error }, { classOnly: true });
            return localFailure<{ subjectId: string }>({ message: 'Acceptance unavailable' });
        }
    } };
}

/** Seed once through the owning publish service. Restarts preserve immutable original wording/time.
 * Explicit consent checkboxes are optional and unchecked; email is a fixture-only local contact.
 * @complexity Two indexed reads/transaction and one bounded publication. */
export async function seedSandboxForm(required: { binding: ReturnType<typeof bindForms>; context: CallContext; clock: ClockPort; ids: IdPort }): Promise<void> {
    const existing = value({ result: await required.binding.publications.findBySlug({ context: required.context, slug: 'lead' }) });
    if (existing) return;
    const wording = [
        { fieldId: 'marketing', purpose: 'marketing_email', topic: 'product', target: 'newsletter', wording: 'Send me sandbox product updates by email.', wordingVersion: 'v1' },
        { fieldId: 'measurement', purpose: 'measurement', topic: 'conversions', target: 'sandbox-measurement', wording: 'Allow sandbox conversion measurement.', wordingVersion: 'v1' },
    ];
    const publication: FormPublication = { scope: required.context.scope, publicationId: idSchema.parse(required.ids.next({})), formDefinitionId: idSchema.parse(required.ids.next({})), slug: 'lead', version: 1,
        fields: [{ id: 'email', label: 'Email (local sandbox)', type: 'email', required: true },
            { id: 'marketing', label: 'Email updates', type: 'checkbox', required: false }, { id: 'measurement', label: 'Measurement', type: 'checkbox', required: false }],
        consent: wording.map(item => ({ ...item, wordingDigest: createHash('sha256').update(item.wording).digest('hex') })), publishedAt: required.clock.now({}) };
    value({ result: await required.binding.forms.publish({ context: required.context, publication }) });
}
