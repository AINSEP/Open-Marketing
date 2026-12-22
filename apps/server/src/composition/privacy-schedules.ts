/** Erasure of the person from scheduled reminders, assistant prompts and the notices they raised.
 * Runs before contacts, leads and forms purge, because their records supply the words to look for. */
import type { CallContext, Outcome, UnitOfWork } from '@open-marketing/contracts';
import type { FormSubjectPort } from '@open-marketing/forms';
import type { LeadsRepoPort } from '@open-marketing/leads';
import { listAlerts } from '../alerts/index.js';
import type { bindIdentity } from './identity.js';
import { createPersonMatcher, type PersonMatcher } from './person-matcher.js';

export type ScheduleErasurePort = (input: { matcher: PersonMatcher }) => Promise<{ left: number }>;
type Sources = { contacts: ReturnType<typeof bindIdentity>['contactsRepo']; leads: Pick<LeadsRepoPort, 'list'>;
    subjects: Pick<FormSubjectPort, 'answers'> };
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

async function personMatcher(required: Sources & Subject): Promise<Outcome<PersonMatcher>> {
    const identifiers = await required.contacts.identifiersFor({ context: required.context, subjectId: required.subjectId });
    if (!identifiers.ok) return identifiers;
    const names = await namesOf(required);
    if (!names.ok) return names;
    const values = (kind: string) => identifiers.value.filter(item => item.kind === kind).map(item => item.normalizedValue);
    return { ok: true, value: createPersonMatcher({ emails: values('email'), phones: values('phone'), names: names.value }) };
}

/** The alert feed is append-only in the database, so a notice naming the person can only be counted. */
async function noticesNaming(required: { context: CallContext; unit: UnitOfWork; matcher: PersonMatcher }): Promise<Outcome<number>> {
    let count = 0;
    let cursor: string | undefined;
    do {
        const page = await listAlerts({ context: required.context, unit: required.unit, query: { limit: 100, ...(cursor ? { cursor } : {}) } });
        if (!page.ok) return page;
        count += page.value.items.filter(notice => required.matcher.mentions(notice.candidate)).length;
        cursor = page.value.cursor ?? undefined;
    } while (cursor);
    return { ok: true, value: count };
}

/** `complete: false` leaves the request unfinished while later participants still run, and so does any
 * failure here: a failed participant would hold back the purges after it. It stays so once contacts has
 * erased the identifiers, because what remains can no longer be checked.
 * @example eraseScheduledMentions({ context, subjectId, subjectIds, contacts, leads, subjects, unit }, { schedules }) */
export async function eraseScheduledMentions(required: Sources & Subject & { unit: UnitOfWork },
    optional: { schedules?: ScheduleErasurePort } = {}): Promise<Outcome<{ complete: boolean; removedCount: number }>> {
    const gone = await mentionsGone(required, optional).catch(() => false);
    return { ok: true, value: { complete: gone, removedCount: 0 } };
}

/** True only when the person could be matched and nothing that names them is left. */
async function mentionsGone(required: Sources & Subject & { unit: UnitOfWork },
    optional: { schedules?: ScheduleErasurePort }): Promise<boolean> {
    const matcher = await personMatcher(required);
    if (!matcher.ok) return false;
    if (matcher.value.empty) return true;
    const scheduled = await optional.schedules?.({ matcher: matcher.value });
    const notices = await noticesNaming({ context: required.context, unit: required.unit, matcher: matcher.value });
    return notices.ok && !scheduled?.left && notices.value === 0;
}
