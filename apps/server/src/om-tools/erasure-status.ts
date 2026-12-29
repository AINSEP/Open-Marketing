/** Plain words for how far an erasure request has got. Built from participant IDs, never personal data. */
import type { ErasureRequest } from '@open-marketing/privacy';
import type { TextErasureProgress } from '../composition/text-erasure.js';

const removedLabels: Readonly<Record<string, string>> = { contacts: 'contact identifiers', forms: 'form answers',
    'web-events': 'web activity', measure: 'measurement records', leads: 'leads' };
const schedulesWaiting = 'Scheduled reminder history still names this person, or past alerts and reminders could not be checked.';
/** These keep what the schedules check searches with while that check is failing. */
const keptForCheck = ['contacts', 'forms', 'leads'];
/** No participant reaches these, so a finished erasure must not sound like it covered them. */
export const notSearched = 'Erasure does not search collections, files attached to chats, or the history an assistant app keeps itself.';
const laterPlaces = 'assistant chats, email and post drafts, saved reports and activity records';
export const cleanedLater = `Sixty days later it also removes them from ${laterPlaces}.`;
const nameRemoved = 'Their name is already removed from their records, so text that only uses their name can no longer be found.';
const laterSubmissions = 'Form submissions sent after the request are not turned into contacts or leads, and what was typed is erased when it carries this person\'s email or phone.';

/** Once the records holding their name are purged, a retry can only search by their address. */
function schedulesReason(required: { participants: ErasureRequest['participants'] }): string {
    const kept = required.participants.filter(item => item.phase === 'purgeLocal' && keptForCheck.includes(item.participantId));
    return kept.every(item => item.status === 'complete') ? schedulesWaiting + ' ' + nameRemoved : schedulesWaiting;
}

/** Requests finished before this clean-up existed have no date. */
function laterTextState({ laterText }: { laterText?: TextErasureProgress | null }): string {
    if (!laterText) return `It did not search ${laterPlaces}.`;
    if (laterText.finishedAt !== null) return `They are also removed from ${laterPlaces}.`;
    return `They are also removed from ${laterPlaces} from ${new Date(laterText.dueAt).toISOString().slice(0, 10)}.`;
}

export function describeErasure(required: { request: ErasureRequest; laterText?: TextErasureProgress | null }) {
    const { status, phase, participants } = required.request;
    const removed = participants.filter(item => item.phase === 'purgeLocal' && item.status === 'complete')
        .flatMap(item => removedLabels[item.participantId] ?? []);
    if (status === 'complete') return { state: 'Erasure is complete. A keyed do-not-process record is kept. ' + laterTextState(required) + ' ' + notSearched, removed, waiting: [], note: laterSubmissions };
    const open = participants.filter(item => item.phase === phase && item.status !== 'complete');
    const checking = open.some(item => item.participantId === 'schedules');
    const unrun = (item: (typeof open)[number]) => {
        if (item.status === 'failed') return 'The last attempt failed.';
        return checking && keptForCheck.includes(item.participantId) ? 'Waiting for the check of past alerts and scheduled reminders.' : 'Not run yet.';
    };
    const waiting = open.map(item => ({ participantId: item.participantId,
        reason: item.participantId === 'schedules' ? schedulesReason({ participants }) : unrun(item) }));
    return { state: 'Erasure is not complete. Processing of this person is blocked; the rest runs in the background and is retried.',
        removed, waiting, note: laterSubmissions };
}
