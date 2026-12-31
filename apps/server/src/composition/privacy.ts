/** Local erasure composition over owning APIs; unavailable removal never unblocks processing. */
import type { CallContext, ClockPort, IdPort, ObserverPort, Outcome, UnitOfWork } from '@open-marketing/contracts';
import { createErasureParticipantRegistry, createPrivacyService, createSqlPrivacyRepo, type ErasureParticipantPort, type PrivacyService } from '@open-marketing/privacy';
import { createSqlJobRepo, jobTenant } from '@open-marketing/jobs';
import type { FormSubjectPort } from '@open-marketing/forms';
import type { MeasurePrivacyPort } from '@open-marketing/measure';
import { createSqlLeadsRepo } from '@open-marketing/leads';
import type { bindIdentity } from './identity.js';
import { localFailure } from './local-auth.js';
import { formRetryPolicy } from './forms.js';
import { bindErasurePhasePlan } from './privacy-plan.js';
import { queueErasure } from './privacy-jobs.js';
import type { createSubjectLane } from './subject-lane.js';
import { eraseScheduledMentions, namesOf, type ScheduleErasurePort } from './privacy-schedules.js';
import { bindTextErasure } from './text-erasure.js';

type Identity = ReturnType<typeof bindIdentity>;
type PhaseInput = Parameters<ErasureParticipantPort['run']>[0];
/** Resolve the whole contacts lineage before erasure; never purge another workspace's subject.
 * @complexity <=1001 subject IDs; owning repository enforces its lineage bound. */
async function subjectIds(required: { identity: Pick<Identity, 'contactsRepo'>; input: Pick<PhaseInput, 'context' | 'subjectId'> }): Promise<Outcome<readonly string[]>> {
    const root = await required.identity.contactsRepo.get({ context: required.input.context, subjectId: required.input.subjectId });
    if (!root.ok) return root;
    if (!root.value) return localFailure({ message: 'Erasure subject unavailable' });
    return { ok: true, value: [...new Set([root.value.subjectId, ...root.value.lineage.map(item => item.sourceSubjectId)])] };
}
/** Associate an OM effect with its phase while preserving the frozen participant inventory. */
function phaseParticipant(required: { id: string; phase: PhaseInput['phase']; run: ErasureParticipantPort['run'] }): ErasureParticipantPort {
    return { id: required.id, async run(input, options = {}) {
        if (input.phase === required.phase) return required.run(input, options);
        return { ok: true, value: { complete: true, removedCount: 0 } };
    } };
}

/** Local-only participants have no external copies: no vendor/hashed transmission adapter is admitted.
 * At purge, call owning methods sequentially; a failure keeps the durable policy barrier in force.
 * @complexity One bounded lineage reload and <=1001 sequential owning purge calls. */
function localParticipant(required: { id: string; identity: Identity; purge: (input: { context: CallContext; subjectId: string }) => Promise<Outcome<void>> }): ErasureParticipantPort {
    return phaseParticipant({ id: required.id, phase: 'purgeLocal', async run(input) {
        const subjects = await subjectIds({ identity: required.identity, input });
        if (!subjects.ok) return subjects;
        for (const subjectId of subjects.value) {
            const result = await required.purge({ context: input.context, subjectId });
            if (!result.ok) return result;
        }
        return { ok: true, value: { complete: true, removedCount: 0 } };
    } });
}
/** Registry lifetime belongs to the sole server root. Durable suppression blocks before phases;
 * contacts retains HMAC tombstones and privacy retains their IDs/key versions/purpose/topic/reason.
 * No external removal is claimed beyond this fixed local sandbox's data inventory.
 * @example bindPrivacy({ unit, identity, subjects, measure, clock, ids, observer, subjectLane }, { schedules });
 * @complexity Eight participants, bounded lineage/digest scans; no cross-feature SQL. */
export function bindPrivacy(required: {
    unit: UnitOfWork; identity: Identity; subjects: FormSubjectPort; measure: MeasurePrivacyPort;
    clock: ClockPort; ids: IdPort; observer: ObserverPort;
    subjectLane: ReturnType<typeof createSubjectLane>;
}, optional: { schedules?: ScheduleErasurePort } = {}) {
    const participants = createErasureParticipantRegistry({});
    const plan = bindErasurePhasePlan({ clock: required.clock });
    const leadsRepo = createSqlLeadsRepo({ unitOfWork: required.unit });
    const textErasure = bindTextErasure(required);
    const sources = { contacts: required.identity.contactsRepo, leads: leadsRepo, subjects: required.subjects, addressDigest: required.identity.addressDigest };
    /** Requests whose schedules check last failed or met a run still under way. It runs first on every pass, and
     * what it searches with (identifiers, and names from form answers and leads) is kept until it can finish. */
    const held = new Set<string>();
    const afterCheck = (participant: ErasureParticipantPort): ErasureParticipantPort => ({ id: participant.id, async run(input, options) {
        if (input.phase === 'purgeLocal' && held.has(input.requestId)) return { ok: true, value: { complete: false, removedCount: 0 } };
        return participant.run(input, options);
    } });
    const contacts = phaseParticipant({ id: 'contacts', phase: 'purgeLocal', async run(input) {
        const result = await required.identity.contactsRepo.purgeIdentifiers({ context: input.context, subjectId: input.subjectId });
        return result.ok ? { ok: true, value: { complete: true, removedCount: 0 } } : result;
    } });
    const policy = phaseParticipant({ id: 'policy', phase: 'plan', async run(input) {
        // Retired addresses too: an erased person must not come back through an old one.
        const identifiers = await required.identity.contactsRepo.retainedDigests({ context: input.context, subjectId: input.subjectId });
        return identifiers.ok ? { ok: true, value: { complete: true, removedCount: 0,
            retainedSuppression: identifiers.value.map(item => ({ identifierDigest: item.identifierDigest, keyVersion: item.keyVersion, purpose: '*', topic: '*', reason: 'erasure' })) } } : identifiers;
    } });
    const jobs: ErasureParticipantPort = { id: 'jobs', async run() {
        // Cancellation commits with the processing block before any erasure phase.
        return { ok: true, value: { complete: true, removedCount: 0 } };
    } };
    /** What the later text cleaning needs, saved while the records holding their name still exist. */
    async function remembered(person: Parameters<typeof namesOf>[0] & { requestId: string }): Promise<boolean> {
        try {
            const names = await namesOf(person);
            if (names.ok) await textErasure.remember({ ...person, names: names.value });
            return names.ok;
        } catch { /* Do not confirm erasure preparation without a successful name lookup. */ return false; }
    }
    const schedules = phaseParticipant({ id: 'schedules', phase: 'purgeLocal', async run(input) {
        const subjects = await subjectIds({ identity: required.identity, input });
        if (!subjects.ok) return subjects;
        const person = { ...sources, context: input.context, subjectId: input.subjectId, subjectIds: subjects.value };
        const check = await remembered({ ...person, requestId: input.requestId })
            ? await eraseScheduledMentions({ ...person, unit: required.unit }, optional) : 'unchecked';
        if (check === 'unchecked' || check === 'waiting') held.add(input.requestId); else held.delete(input.requestId);
        return { ok: true, value: { complete: check === 'clear', removedCount: 0 } };
    } });
    const inventory = [schedules, afterCheck(contacts), policy, jobs,
        afterCheck(localParticipant({ id: 'forms', identity: required.identity, purge: input => required.subjects.purgeSubject(input) })),
        localParticipant({ id: 'web-events', identity: required.identity, purge: input => required.identity.webRepo.purgeSubject(input) }),
        localParticipant({ id: 'measure', identity: required.identity, purge: input => required.measure.purgeSubject(input) }),
        afterCheck(localParticipant({ id: 'leads', identity: required.identity, purge: input => leadsRepo.purgeSubject(input) })),
    ];
    for (const participant of inventory) {
        const result = participants.register({ participant });
        if (!result.ok) throw new Error('Privacy participant registration failed');
    }
    /** Every processing block borrows one session; phase work keeps the existing inventory. */
    function service(binding: { unit: UnitOfWork }): PrivacyService {
        return createPrivacyService({ repo: createSqlPrivacyRepo({ unitOfWork: binding.unit }), participants, plan, clock: required.clock, ids: required.ids,
            block: { block: input => binding.unit.transaction({ work: async ({ session }) => {
                const identity = required.identity.forTransaction({ unit: session });
                const snapshot = await identity.policy.snapshot({ context: input.context, subjectId: input.subjectId });
                if (!snapshot.ok) return snapshot;
                const result = snapshot.value.suppressions.some(item => item.channel === 'om.processing') ? { ok: true as const, value: undefined }
                    : await identity.policy.appendEvidence({ context: input.context, evidence: { id: 'privacy.' + input.requestId,
                        scope: input.context.scope, subjectId: input.subjectId, sourceId: input.requestId, recordedAt: required.clock.now({}), kind: 'suppression',
                        suppression: { channel: 'om.processing', start: 0, end: Number.MAX_SAFE_INTEGER } } });
                if (!result.ok) return result;
                const subjects = await subjectIds({ identity, input });
                if (!subjects.ok) return subjects;
                const jobs = createSqlJobRepo({ database: session, clock: required.clock, ids: required.ids, retryPolicy: formRetryPolicy });
                await jobs.outbox.cancelBySubject({ tenantId: jobTenant(input), subjectIds: subjects.value, now: required.clock.now({}) });
                return { ok: true, value: undefined };
            } }) } });
    }
    const root = service(required);
    const privacy: PrivacyService = { ...root, requestErasure: (input, options) => required.subjectLane.run({ ...input, subjectIds: [input.subjectId], work: () =>
        required.unit.transaction({ work: async ({ session }) => {
            const recorded = await service({ unit: session }).requestErasure(input, options);
            if (!recorded.ok) return recorded;
            // Same transaction, so a crash keeps both or neither, and a refused enqueue records nothing.
            const queued = await queueErasure({ unit: session, clock: required.clock, ids: required.ids, context: input.context, requestId: recorded.value.requestId }, options);
            return queued.ok ? recorded : queued;
        } }) }, options),
        async advance(input, options) {
            const request = await root.status(input, options);
            return request.ok ? required.subjectLane.run({ context: input.context, subjectIds: [request.value.subjectId], work: () => root.advance(input, options) }, options) : request;
        } };
    return { privacy, participants, textErasure };
}
