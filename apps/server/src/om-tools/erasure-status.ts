/** Plain words for how far an erasure request has got. Built from participant IDs, never personal data. */
import type { ErasureRequest } from '@open-marketing/privacy';

const removedLabels: Readonly<Record<string, string>> = { contacts: 'contact identifiers', forms: 'form answers',
    'web-events': 'web activity', measure: 'measurement records', leads: 'leads' };
const waitingReasons: Readonly<Record<string, string>> = {
    schedules: 'Scheduled reminder history still names this person, or past alerts and reminders could not be checked.',
};
/** These keep what the schedules check searches with while that check is failing. */
const keptForCheck = ['contacts', 'forms', 'leads'];
const laterSubmissions = 'Form submissions sent after the request are not turned into contacts or leads, and what was typed is erased when it carries this person\'s email or phone.';

export function describeErasure(required: { request: ErasureRequest }) {
    const { status, phase, participants } = required.request;
    const removed = participants.filter(item => item.phase === 'purgeLocal' && item.status === 'complete')
        .flatMap(item => removedLabels[item.participantId] ?? []);
    if (status === 'complete') return { state: 'Erasure is complete. A keyed do-not-process record is kept.', removed, waiting: [], note: laterSubmissions };
    const open = participants.filter(item => item.phase === phase && item.status !== 'complete');
    const checking = open.some(item => item.participantId === 'schedules');
    const unrun = (item: (typeof open)[number]) => {
        if (item.status === 'failed') return 'The last attempt failed.';
        return checking && keptForCheck.includes(item.participantId) ? 'Waiting for the check of past alerts and scheduled reminders.' : 'Not run yet.';
    };
    const waiting = open.map(item => ({ participantId: item.participantId, reason: waitingReasons[item.participantId] ?? unrun(item) }));
    return { state: 'Erasure is not complete. Processing of this person is blocked; the rest runs in the background and is retried.',
        removed, waiting, note: laterSubmissions };
}
