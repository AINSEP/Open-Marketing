/** Plain words for how far an erasure request has got. Built from participant IDs, never personal data. */
import type { ErasureRequest } from '@open-marketing/privacy';

const removedLabels: Readonly<Record<string, string>> = { contacts: 'contact identifiers', forms: 'form answers',
    'web-events': 'web activity', measure: 'measurement records', leads: 'leads' };
const waitingReasons: Readonly<Record<string, string>> = {
    schedules: 'Past alerts or scheduled reminders still name this person, or could not be checked.',
};
const laterSubmissions = 'Form submissions sent after the request are not turned into contacts or leads, but what was typed stays in the form submissions.';

export function describeErasure(required: { request: ErasureRequest }) {
    const { status, phase, participants } = required.request;
    const removed = participants.filter(item => item.phase === 'purgeLocal' && item.status === 'complete')
        .flatMap(item => removedLabels[item.participantId] ?? []);
    if (status === 'complete') return { state: 'Erasure is complete. A keyed do-not-process record is kept.', removed, waiting: [], note: laterSubmissions };
    const waiting = participants.filter(item => item.phase === phase && item.status !== 'complete')
        .map(item => ({ participantId: item.participantId, reason: waitingReasons[item.participantId]
            ?? (item.status === 'failed' ? 'The last attempt failed.' : 'Not run yet.') }));
    return { state: 'Erasure is not complete. Processing of this person is blocked; the rest runs in the background and is retried.',
        removed, waiting, note: laterSubmissions };
}
