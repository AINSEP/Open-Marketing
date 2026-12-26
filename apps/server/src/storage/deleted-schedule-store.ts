export type DeletedSchedule = { id: string; words: unknown };
type Query = (required: { text: string; values: readonly [string] }) => readonly unknown[];
type DeletedRow = { id: string; name: string; prompt: string; job: string | null; delivery: string | null };

/** The runtime store lists only live schedules, so deleted ones are read from its table. Drop this when it can
 * list them. @example deletedSchedules({ query, scope }) */
export function deletedSchedules({ query, scope }: { query: Query; scope: string }): DeletedSchedule[] {
    const rows = query({ text: `SELECT id,name,prompt,job_json AS job,delivery_json AS delivery FROM jini_routines
        WHERE scope=? AND deleted_at IS NOT NULL`, values: [scope] }) as DeletedRow[];
    return rows.map(row => ({ id: row.id, words: [row.name, row.prompt, JSON.parse(row.job ?? 'null'), JSON.parse(row.delivery ?? 'null')] }));
}
