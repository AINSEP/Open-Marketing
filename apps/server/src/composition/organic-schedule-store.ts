import type { CallContext, SqlSession } from '@open-marketing/contracts';
import { idSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import { reviewTime, scheduleData, scheduleKey, scheduleState, type ScheduleData, type ScheduleKey, type ScheduleState } from './organic-schedule-types.js';

type Scoped = { session: SqlSession; context: CallContext };
const rowSchema = scheduleKey.extend({ jobId: idSchema, state: scheduleState, payload: z.string().max(32_000) });
type ScheduleRow = Omit<z.infer<typeof rowSchema>, 'payload'> & { data: ScheduleData };
const projection = 'schedule_id AS scheduleId, job_id AS jobId, revision, state, payload';

function decode({ row }: { row: unknown }): ScheduleRow {
    const { payload, ...metadata } = rowSchema.parse(row);
    return { ...metadata, data: scheduleData.parse(JSON.parse(payload)) };
}
function scope({ context: { scope } }: Pick<Scoped, 'context'>) { return [scope.ownerId, scope.workspaceId]; }

export async function readSchedule(input: Scoped & { scheduleId: string }) {
    const result = await input.session.query({ text: 'SELECT ' + projection + ' FROM server_organic_schedule WHERE owner_id=$1 AND workspace_id=$2 AND schedule_id=$3',
        values: [...scope(input), input.scheduleId] });
    return result.rows[0] ? decode({ row: result.rows[0] }) : null;
}

export async function listSchedules(input: Scoped & { limit: number; cursor: string }) {
    const result = await input.session.query({ text: 'SELECT ' + projection + ' FROM server_organic_schedule WHERE owner_id=$1 AND workspace_id=$2 AND schedule_id>$3 ORDER BY schedule_id LIMIT $4',
        values: [...scope(input), input.cursor, input.limit + 1] });
    const items = result.rows.slice(0, input.limit).map(row => decode({ row }));
    return { items, cursor: result.rows.length > input.limit ? items.at(-1)!.scheduleId : null };
}

export async function insertSchedule(input: Scoped & ScheduleRow) {
    await input.session.query({ text: 'INSERT INTO server_organic_schedule(owner_id, workspace_id, schedule_id, job_id, revision, state, payload) VALUES($1,$2,$3,$4,$5,$6,$7)',
        values: [...scope(input), input.scheduleId, input.jobId, input.revision, input.state, JSON.stringify(input.data)] });
}

export async function replaceSchedule(input: Scoped & ScheduleRow) {
    await input.session.query({ text: "UPDATE server_organic_schedule SET job_id=$4, revision=$5, payload=$6 WHERE owner_id=$1 AND workspace_id=$2 AND schedule_id=$3 AND state='scheduled' AND revision=$7",
        values: [...scope(input), input.scheduleId, input.jobId, input.revision, JSON.stringify(input.data), input.revision - 1] });
}

export async function settleSchedule(input: Scoped & { key: ScheduleKey; state: ScheduleState }) {
    await input.session.query({ text: "UPDATE server_organic_schedule SET state=$4 WHERE owner_id=$1 AND workspace_id=$2 AND schedule_id=$3 AND state='scheduled' AND revision=$5",
        values: [...scope(input), input.key.scheduleId, input.state, input.key.revision] });
}

const calendarRow = z.object({ scheduleId: idSchema, ...reviewTime });

/** Calendar accepts windows of at most 50 days and displays up to 200 matches.
 * Bound the candidate set before Calendar applies its own search and merge. */
export async function scheduleRange(input: Scoped & { start: number; end: number }) {
    const duration = input.end - input.start;
    if (!(duration > 0 && duration <= 50 * 86_400_000)) throw new RangeError('Invalid schedule range');
    const result = await input.session.query({ text: `SELECT schedule_id AS scheduleId,
        json_extract(payload,'$.scheduledAt') AS scheduledAt, json_extract(payload,'$.timeZone') AS timeZone
        FROM server_organic_schedule WHERE owner_id=$1 AND workspace_id=$2 AND state='scheduled'
        AND json_extract(payload,'$.scheduledAt') >= $3 AND json_extract(payload,'$.scheduledAt') < $4
        ORDER BY scheduledAt, schedule_id LIMIT 200`, values: [...scope(input), input.start, input.end] });
    return result.rows.map(row => calendarRow.parse(row));
}
