/** Sixty days after a person is erased, their details also leave chats, drafts, saved reports and activity records.
 * Not covered: collections, files attached to chats, and the assistant app's own history on the computer. */
import { z } from 'zod';
import type { CallContext, ClockPort, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import type { bindIdentity } from './identity.js';
import { createNameScrubber, digestNames, savedNamesSchema, type SavedNames } from './person-digests.js';
import { createPersonMatcher } from './person-matcher.js';
import { retiredAddresses } from './privacy-schedules.js';
import { textAreas, type Scrub } from './text-erasure-areas.js';

export const textErasureDelayMs = 60 * 86_400_000;
export type TextErasure = ReturnType<typeof bindTextErasure>;
export type TextErasureProgress = { dueAt: number; finishedAt: number | null };

const savedNames = z.string().transform(text => savedNamesSchema.parse(JSON.parse(text)));
const dueSchema = z.object({ request_id: z.string(), subject_id: z.string(), names: savedNames, area: z.number(), position: z.number() });
const progressSchema = z.object({ due_at: z.number(), finished_at: z.number().nullable() });
const requestKey = ({ context, requestId }: { context: CallContext; requestId: string }) => [context.scope.ownerId, context.scope.workspaceId, requestId];
const thisRequest = 'owner_id=$1 AND workspace_id=$2 AND request_id=$3';

/** @example bindTextErasure({ unit, clock, identity }) */
export function bindTextErasure(required: { unit: UnitOfWork; clock: ClockPort;
    identity: Pick<ReturnType<typeof bindIdentity>, 'contactsRepo' | 'addressDigest' | 'nameDigest'> }) {
    const { unit, clock, identity: { contactsRepo, addressDigest, nameDigest } } = required;
    const run = (input: Parameters<SqlSession['query']>[0]) => unit.transaction({ work: ({ session }) => session.query(input) });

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
            const found = digestNames({ names, nameDigest });
            await unit.transaction({ work: async ({ session }) => {
                const { rows } = await session.query({ text: `SELECT names FROM server_text_erasure WHERE ${thisRequest}`, values: requestKey({ context, requestId }) });
                const before = rows[0] ? savedNames.parse(rows[0].names) : [];
                const all = new Map([...before, ...found].map(name => [name.digest, name]));
                await session.query({ text: `INSERT INTO server_text_erasure (owner_id,workspace_id,request_id,subject_id,names,due_at) VALUES ($1,$2,$3,$4,$5,$6)
                    ON CONFLICT (owner_id,workspace_id,request_id) DO UPDATE SET names=excluded.names WHERE server_text_erasure.finished_at IS NULL`,
                    values: [...requestKey({ context, requestId }), subjectId, JSON.stringify([...all.values()]), clock.now({}) + textErasureDelayMs] });
            } });
        },
        async progress({ context, requestId }: { context: CallContext; requestId: string }): Promise<TextErasureProgress | null> {
            const { rows } = await run({ text: `SELECT due_at,finished_at FROM server_text_erasure WHERE ${thisRequest}`, values: requestKey({ context, requestId }) });
            if (!rows[0]) return null;
            const row = progressSchema.parse(rows[0]);
            return { dueAt: row.due_at, finishedAt: row.finished_at };
        },
        /** Cleans one page of the oldest due erasure; false when none is due. A page that fails runs again. */
        async advance({ context }: { context: CallContext }): Promise<boolean> {
            const now = clock.now({});
            const { rows } = await run({ text: `SELECT request_id,subject_id,names,area,position FROM server_text_erasure
                WHERE owner_id=$1 AND workspace_id=$2 AND finished_at IS NULL AND due_at<=$3 ORDER BY due_at,request_id LIMIT 1`,
                values: [context.scope.ownerId, context.scope.workspaceId, now] });
            if (!rows[0]) return false;
            const due = dueSchema.parse(rows[0]);
            const key = requestKey({ context, requestId: due.request_id });
            const area = textAreas[due.area];
            if (!area) {
                await run({ text: `UPDATE server_text_erasure SET finished_at=$4,names='[]' WHERE ${thisRequest}`, values: [...key, now] });
                return true;
            }
            const scrub = await scrubber({ context, subjectId: due.subject_id, names: due.names });
            const position = await area({ unit, context, now, scrub, after: due.position });
            await run({ text: `UPDATE server_text_erasure SET area=$4,position=$5 WHERE ${thisRequest}`,
                values: [...key, position === null ? due.area + 1 : due.area, position ?? 0] });
            return true;
        },
    };
}
