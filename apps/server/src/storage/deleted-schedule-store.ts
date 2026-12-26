import type { createSqliteRoutineStore } from '@jini-ai/daemon/routines/sqlite';

export type DeletedSchedule = { id: string; words: unknown };
type DeletedRow = { id: string; name: string; prompt: string; job: string | null; delivery: string | null };

/** The runtime store lists only live schedules, so deleted ones are read from its table. Drop this when it can
 * list them. @example deletedSchedules({ db, scope }) */
export function deletedSchedules(required: { db: Parameters<typeof createSqliteRoutineStore>[0]['db']; scope: string }): DeletedSchedule[] {
    const rows = required.db.prepare(`SELECT id,name,prompt,job_json AS job,delivery_json AS delivery FROM jini_routines
        WHERE scope=? AND deleted_at IS NOT NULL`).all(required.scope) as DeletedRow[];
    return rows.map(row => ({ id: row.id, words: [row.name, row.prompt, JSON.parse(row.job ?? 'null'), JSON.parse(row.delivery ?? 'null')] }));
}
