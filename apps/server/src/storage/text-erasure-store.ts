import { z } from 'zod';
import type { CallContext, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { savedNamesSchema, type SavedNames } from '../composition/person-digests.js';

type Request = { context: CallContext; requestId: string };
const savedNames = z.string().transform(text => savedNamesSchema.parse(JSON.parse(text)));
const dueSchema = z.object({ request_id: z.string(), subject_id: z.string(), names: savedNames, area: z.number(), position: z.number() });
const progressSchema = z.object({ due_at: z.number(), finished_at: z.number().nullable() });
const requestKey = ({ context, requestId }: Request) => [context.scope.ownerId, context.scope.workspaceId, requestId];
const thisRequest = 'owner_id=$1 AND workspace_id=$2 AND request_id=$3';

export function createTextErasureStore({ unit }: { unit: UnitOfWork }) {
    const query = (input: Parameters<SqlSession['query']>[0]) => unit.transaction({ work: ({ session }) => session.query(input) });
    return {
        async remember({ subjectId, names, dueAt, ...request }: Request & { subjectId: string; names: SavedNames; dueAt(): number }): Promise<void> {
            const key = requestKey(request);
            await unit.transaction({ work: async ({ session }) => {
                const { rows } = await session.query({ text: `SELECT names FROM server_text_erasure WHERE ${thisRequest}`, values: key });
                const before = rows[0] ? savedNames.parse(rows[0].names) : [];
                const all = new Map([...before, ...names].map(name => [name.digest, name]));
                await session.query({ text: `INSERT INTO server_text_erasure (owner_id,workspace_id,request_id,subject_id,names,due_at) VALUES ($1,$2,$3,$4,$5,$6)
                    ON CONFLICT (owner_id,workspace_id,request_id) DO UPDATE SET names=excluded.names WHERE server_text_erasure.finished_at IS NULL`,
                    values: [...key, subjectId, JSON.stringify([...all.values()]), dueAt()] });
            } });
        },
        async progress(request: Request) {
            const { rows } = await query({ text: `SELECT due_at,finished_at FROM server_text_erasure WHERE ${thisRequest}`, values: requestKey(request) });
            if (!rows[0]) return null;
            const row = progressSchema.parse(rows[0]);
            return { dueAt: row.due_at, finishedAt: row.finished_at };
        },
        async oldestDue({ context, now }: { context: CallContext; now: number }) {
            const { rows } = await query({ text: `SELECT request_id,subject_id,names,area,position FROM server_text_erasure
                WHERE owner_id=$1 AND workspace_id=$2 AND finished_at IS NULL AND due_at<=$3 ORDER BY due_at,request_id LIMIT 1`,
                values: [context.scope.ownerId, context.scope.workspaceId, now] });
            return rows[0] ? dueSchema.parse(rows[0]) : null;
        },
        async finish({ now, ...request }: Request & { now: number }): Promise<void> {
            await query({ text: `UPDATE server_text_erasure SET finished_at=$4,names='[]' WHERE ${thisRequest}`, values: [...requestKey(request), now] });
        },
        async savePosition({ area, position, ...request }: Request & { area: number; position: number }): Promise<void> {
            await query({ text: `UPDATE server_text_erasure SET area=$4,position=$5 WHERE ${thisRequest}`, values: [...requestKey(request), area, position] });
        },
    };
}
