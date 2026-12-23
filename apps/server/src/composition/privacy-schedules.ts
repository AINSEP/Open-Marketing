/** Erasure of the person from scheduled reminders, assistant prompts and the notices they raised.
 * Runs before contacts, leads and forms purge, because their records supply the words to look for. */
import type { CallContext, Outcome, UnitOfWork } from '@open-marketing/contracts';
import type { FormSubjectPort } from '@open-marketing/forms';
import type { LeadsRepoPort } from '@open-marketing/leads';
import { listAlerts } from '../alerts/index.js';
import type { bindIdentity } from './identity.js';
import { createPersonMatcher, type PersonDetails, type PersonMatcher } from './person-matcher.js';

export type ScheduleErasurePort = (input: { matcher: PersonMatcher }) => Promise<{ left: number }>;
type Sources = { contacts: ReturnType<typeof bindIdentity>['contactsRepo']; leads: Pick<LeadsRepoPort, 'list'>;
    subjects: Pick<FormSubjectPort, 'answers'>; addressDigest: ReturnType<typeof bindIdentity>['addressDigest'] };
type Subject = { context: CallContext; subjectId: string; subjectIds: readonly string[] };

function answeredNames(answers: Readonly<Record<string, unknown>>): string[] {
    const fields = new Map(Object.entries(answers).flatMap(([key, value]) =>
        typeof value === 'string' ? [[key.toLowerCase().replace(/[^a-z]/g, ''), value.trim()] as const] : []));
    const split = [fields.get('firstname'), fields.get('lastname')].filter(Boolean).join(' ');
    return [fields.get('name'), fields.get('fullname'), split].filter((name): name is string => !!name);
}

async function namesOf(required: Sources & Subject): Promise<Outcome<string[]>> {
    const names: string[] = [];
    for (const subjectId of required.subjectIds) {
        const answers = await required.subjects.answers({ context: required.context, subjectId });
        if (!answers.ok) return answers;
        names.push(...answers.value.flatMap(answeredNames));
        const leads = await required.leads.list({ context: required.context, query: { subjectId, page: { limit: 100 } } });
        if (!leads.ok) return leads;
        names.push(...leads.value.items.flatMap(lead => lead.manual ? [lead.manual.name] : []));
    }
    return { ok: true, value: names };
}

/** A corrected or removed address has no stored text left, so text is matched by its kept digest. */
async function retiredAddresses(required: Sources & Subject & { active: ReadonlySet<string> }): Promise<Outcome<PersonDetails['retired']>> {
    const kept = await required.contacts.retainedDigests({ context: required.context, subjectId: required.subjectId });
    if (!kept.ok) return kept;
    const retired = kept.value.filter(item => !required.active.has(item.identifierDigest) && (item.kind === 'email' || item.kind === 'phone'));
    if (!retired.length) return { ok: true, value: undefined };
    return { ok: true, value: ({ kind, value }) => retired.some(item =>
        item.kind === kind && required.addressDigest({ kind, value, keyVersion: item.keyVersion }) === item.identifierDigest) };
}

async function personMatcher(required: Sources & Subject): Promise<Outcome<PersonMatcher>> {
    const identifiers = await required.contacts.identifiersFor({ context: required.context, subjectId: required.subjectId });
    if (!identifiers.ok) return identifiers;
    const names = await namesOf(required);
    if (!names.ok) return names;
    const retired = await retiredAddresses({ ...required, active: new Set(identifiers.value.map(item => item.identifierDigest)) });
    if (!retired.ok) return retired;
    const values = ({ kind }: { kind: string }) => identifiers.value.filter(item => item.kind === kind).map(item => item.normalizedValue);
    return { ok: true, value: createPersonMatcher({ emails: values({ kind: 'email' }), phones: values({ kind: 'phone' }), names: names.value, retired: retired.value }) };
}

/** The alert feed is append-only in the database, so a notice naming the person can only be counted. */
async function noticesNaming(required: { context: CallContext; unit: UnitOfWork; matcher: PersonMatcher }): Promise<Outcome<number>> {
    let count = 0;
    let cursor: string | undefined;
    do {
        const page = await listAlerts({ context: required.context, unit: required.unit, query: { limit: 100, ...(cursor ? { cursor } : {}) } });
        if (!page.ok) return page;
        count += page.value.items.filter(notice => required.matcher.mentions({ value: notice.candidate })).length;
        cursor = page.value.cursor ?? undefined;
    } while (cursor);
    return { ok: true, value: count };
}

/** 'remaining' means the person is still named somewhere, or can no longer be looked up. 'unchecked' means
 * the check itself failed, so whatever it searches with must be kept for the retry. */
export type MentionCheck = 'clear' | 'remaining' | 'unchecked';

/** Never fails: a failed participant would hold back the purges after it.
 * @example eraseScheduledMentions({ context, subjectId, subjectIds, contacts, leads, subjects, unit }, { schedules }) */
export async function eraseScheduledMentions(required: Sources & Subject & { unit: UnitOfWork },
    optional: { schedules?: ScheduleErasurePort } = {}): Promise<MentionCheck> {
    return checkMentions(required, optional).catch(() => 'unchecked' as const);
}

async function checkMentions(required: Sources & Subject & { unit: UnitOfWork },
    optional: { schedules?: ScheduleErasurePort }): Promise<MentionCheck> {
    const matcher = await personMatcher(required);
    // Forbidden means contacts already erased the identifiers, so there is nothing left to keep.
    if (!matcher.ok) return matcher.error.code === 'forbidden' ? 'remaining' : 'unchecked';
    if (matcher.value.empty) return 'clear';
    const scheduled = await optional.schedules?.({ matcher: matcher.value });
    const notices = await noticesNaming({ context: required.context, unit: required.unit, matcher: matcher.value });
    if (!notices.ok) return 'unchecked';
    return scheduled?.left || notices.value > 0 ? 'remaining' : 'clear';
}
