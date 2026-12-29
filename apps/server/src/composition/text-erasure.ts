/** Sixty days after a person is erased, their details also leave chats, drafts, saved reports and activity records.
 * Not covered: collections, files attached to chats, and the assistant app's own history on the computer. */
import type { CallContext, ClockPort, UnitOfWork } from '@open-marketing/contracts';
import type { bindIdentity } from './identity.js';
import { createNameScrubber, digestNames, type SavedNames } from './person-digests.js';
import { createPersonMatcher } from './person-matcher.js';
import { retiredAddresses } from './privacy-schedules.js';
import { createTextErasureStore } from '../storage/text-erasure-store.js';
import { textAreas, type Scrub } from './text-erasure-areas.js';

export const textErasureDelayMs = 60 * 86_400_000;
export type TextErasure = ReturnType<typeof bindTextErasure>;
export type TextErasureProgress = { dueAt: number; finishedAt: number | null };

/** @example bindTextErasure({ unit, clock, identity }) */
export function bindTextErasure(required: { unit: UnitOfWork; clock: ClockPort;
    identity: Pick<ReturnType<typeof bindIdentity>, 'contactsRepo' | 'addressDigest' | 'nameDigest'> }) {
    const { unit, clock, identity: { contactsRepo, addressDigest, nameDigest } } = required;
    const store = createTextErasureStore({ unit });

    /** Contacts keep the digests of every address, so only the names need saving here. */
    async function scrubber({ context, subjectId, names }: { context: CallContext; subjectId: string; names: SavedNames }): Promise<Scrub> {
        const retired = await retiredAddresses({ context, subjectId, contacts: contactsRepo, addressDigest, active: new Set() });
        if (!retired.ok) throw new Error('The person\'s address digests could not be read');
        const addresses = createPersonMatcher({ emails: [], phones: [], names: [], retired: retired.value });
        const scrubNames = createNameScrubber({ saved: names, nameDigest });
        // Text inside stored JSON spells a line break as a backslash and a letter, which would join the next word.
        return ({ text }) => text.split(/(\\[nrt])/).map((part, index) =>
            index % 2 ? part : scrubNames({ text: addresses.scrub({ text: part }) })).join('');
    }
    return {
        /** Runs before the person's records are purged, on every attempt. The first one sets the date. */
        async remember({ context, requestId, subjectId, names }: { context: CallContext; requestId: string; subjectId: string; names: readonly string[] }): Promise<void> {
            await store.remember({ context, requestId, subjectId, names: digestNames({ names, nameDigest }),
                dueAt: () => clock.now({}) + textErasureDelayMs });
        },
        progress: store.progress,
        /** Cleans one page of the oldest due erasure; false when none is due. A page that fails runs again. */
        async advance({ context }: { context: CallContext }): Promise<boolean> {
            const now = clock.now({});
            const due = await store.oldestDue({ context, now });
            if (!due) return false;
            const request = { context, requestId: due.request_id };
            const area = textAreas[due.area];
            if (!area) {
                await store.finish({ ...request, now });
                return true;
            }
            const scrub = await scrubber({ context, subjectId: due.subject_id, names: due.names });
            const position = await area({ unit, context, now, scrub, after: due.position });
            await store.savePosition({ ...request, area: position === null ? due.area + 1 : due.area, position: position ?? 0 });
            return true;
        },
    };
}
