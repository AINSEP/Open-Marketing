/** Erasure of the person from scheduled reminders, assistant prompts and the notices those and others raised.
 * Runs before contacts, leads and forms purge, because their records supply the words to look for. */
import type { CallContext, Outcome, UnitOfWork } from '@open-marketing/contracts';
import type { FormSubjectPort } from '@open-marketing/forms';
import type { LeadsRepoPort } from '@open-marketing/leads';
import { alertCandidateSchema, listAlerts, redactAlert, type AlertCandidate, type AlertNotice } from '../alerts/index.js';
import type { bindIdentity } from './identity.js';
import type { ScheduleErasure } from './schedule-erasure.js';
import { createPersonMatcher, erasedMark, type PersonDetails, type PersonMatcher } from './person-matcher.js';

export type ScheduleErasurePort = (input: { matcher: PersonMatcher }) => Promise<ScheduleErasure>;
type Sources = { contacts: ReturnType<typeof bindIdentity>['contactsRepo']; leads: Pick<LeadsRepoPort, 'list'>;
    subjects: Pick<FormSubjectPort, 'answers'>; addressDigest: ReturnType<typeof bindIdentity>['addressDigest'] };
type Subject = { context: CallContext; subjectId: string; subjectIds: readonly string[] };

function answeredNames(answers: Readonly<Record<string, unknown>>): string[] {
    const fields = new Map(Object.entries(answers).flatMap(([key, value]) =>
        typeof value === 'string' ? [[key.toLowerCase().replace(/[^a-z]/g, ''), value.trim()] as const] : []));
    const split = [fields.get('firstname'), fields.get('lastname')].filter(Boolean).join(' ');
    return [fields.get('name'), fields.get('fullname'), split].filter((name): name is string => !!name);
}

export async function namesOf(required: Sources & Subject): Promise<Outcome<string[]>> {
    const names: string[] = [];
    for (const subjectId of required.subjectIds) {
        const answers = await required.subjects.answers({ context: required.context, subjectId });
        if (!answers.ok) return answers;
        names.push(...answers.value.flatMap(answeredNames));
        let cursor: string | undefined;
        do {
            const leads = await required.leads.list({ context: required.context, query: { subjectId, page: { limit: 100, cursor } } });
            if (!leads.ok) return leads;
            names.push(...leads.value.items.flatMap(lead => lead.manual ? [lead.manual.name] : []));
            cursor = leads.value.cursor ?? undefined;
        } while (cursor);
    }
    return { ok: true, value: names };
}

/** A corrected or removed address has no stored text left, so text is matched by its kept digest. */
export async function retiredAddresses(required: Pick<Sources, 'contacts' | 'addressDigest'> & Omit<Subject, 'subjectIds'> & { active: ReadonlySet<string> }): Promise<Outcome<PersonDetails['retired']>> {
    const kept = await required.contacts.retainedDigests({ context: required.context, subjectId: required.subjectId });
    if (!kept.ok) return kept;
    const retired = kept.value.filter(item => !required.active.has(item.identifierDigest) && (item.kind === 'email' || item.kind === 'phone'));
    if (!retired.length) return { ok: true, value: undefined };
    return { ok: true, value: ({ kind, value }) => retired.some(item =>
        item.kind === kind && required.addressDigest({ kind, value, keyVersion: item.keyVersion }) === item.identifierDigest) };
}

/** `nameLost`: the contact purge already ran and took every record of their name with it. */
type Person = { matcher: PersonMatcher; nameLost: boolean };

async function findPerson(required: Sources & Subject): Promise<Outcome<Person>> {
    const identifiers = await required.contacts.identifiersFor({ context: required.context, subjectId: required.subjectId });
    // Forbidden means contacts already erased the addresses. Their digests are kept, so text can still be matched.
    const purged = !identifiers.ok && identifiers.error.code === 'forbidden';
    if (!identifiers.ok && !purged) return identifiers;
    const active = identifiers.ok ? identifiers.value : [];
    const names = await namesOf(required);
    if (!names.ok) return names;
    const retired = await retiredAddresses({ ...required, active: new Set(active.map(item => item.identifierDigest)) });
    if (!retired.ok) return retired;
    const values = ({ kind }: { kind: string }) => active.filter(item => item.kind === kind).map(item => item.normalizedValue);
    return { ok: true, value: { nameLost: purged && names.value.length === 0,
        matcher: createPersonMatcher({ emails: values({ kind: 'email' }), phones: values({ kind: 'phone' }), names: names.value, retired: retired.value }) } };
}

/** The same notice without the person, or nothing when it names nobody to remove. Without their name, their
 * address marks a whole reminder as theirs, so all its words go. */
function withoutPerson(required: { candidate: AlertCandidate } & Person): AlertCandidate | undefined {
    const { dedupKey, ...words } = required.candidate;
    if (!required.matcher.mentions({ value: words })) return undefined;
    const clean = required.nameLost && words.kind === 'reminder' ? { ...words, title: erasedMark, body: erasedMark }
        : required.matcher.scrubValue({ value: words });
    return alertCandidateSchema.parse({ ...clean, dedupKey });
}

type Feed = { context: CallContext; unit: UnitOfWork } & Person;

async function redactNotices(required: Feed & { notices: readonly AlertNotice[] }): Promise<Outcome<void>> {
    for (const { noticeId, candidate: stored } of required.notices) {
        const candidate = withoutPerson({ ...required, candidate: stored });
        if (!candidate) continue;
        const saved = await redactAlert({ context: required.context, unit: required.unit, noticeId, candidate });
        if (!saved.ok) return saved;
    }
    return { ok: true, value: undefined };
}

async function scrubNotices(required: Feed): Promise<Outcome<void>> {
    let cursor: string | undefined;
    do {
        const page = await listAlerts({ context: required.context, unit: required.unit, query: { limit: 100, ...(cursor ? { cursor } : {}) } });
        if (!page.ok) return page;
        const saved = await redactNotices({ ...required, notices: page.value.items });
        if (!saved.ok) return saved;
        cursor = page.value.cursor ?? undefined;
    } while (cursor);
    return { ok: true, value: undefined };
}

/** 'remaining' means the scheduler's run history still names the person. 'waiting' means the same, but only until
 * a run under way ends. 'unchecked' means the check or a removal failed. After the last two, whatever the check
 * searches with must be kept for the retry. */
export type MentionCheck = 'clear' | 'remaining' | 'waiting' | 'unchecked';

/** Never fails: a failed participant would hold back the purges after it.
 * @example eraseScheduledMentions({ context, subjectId, subjectIds, contacts, leads, subjects, unit }, { schedules }) */
export async function eraseScheduledMentions(required: Sources & Subject & { unit: UnitOfWork },
    optional: { schedules?: ScheduleErasurePort } = {}): Promise<MentionCheck> {
    return checkMentions(required, optional).catch(() => /* Failed inspection is inconclusive and cannot certify erasure. */ 'unchecked' as const);
}

async function checkMentions(required: Sources & Subject & { unit: UnitOfWork },
    optional: { schedules?: ScheduleErasurePort }): Promise<MentionCheck> {
    const person = await findPerson(required);
    if (!person.ok) return 'unchecked';
    const { matcher } = person.value;
    if (matcher.empty) return 'clear';
    const scheduled = await optional.schedules?.({ matcher });
    const notices = await scrubNotices({ ...person.value, context: required.context, unit: required.unit });
    if (!notices.ok) return 'unchecked';
    if (!scheduled?.left) return 'clear';
    return scheduled.waiting ? 'waiting' : 'remaining';
}
