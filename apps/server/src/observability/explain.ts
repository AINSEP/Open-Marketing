import type Database from 'better-sqlite3';

export type Lookup = { trace: string } | { run: string } | { job: string };
type Step = { at: number; name: string; verdict: string; detail: string | null };
const limit = 500;

function selection({ key, jobs }: { key: Lookup; jobs: boolean }) {
    if ('trace' in key) return { sql: 'SELECT @id AS trace_id', id: key.trace };
    if ('job' in key) return { sql: jobs ? 'SELECT trace_id FROM job_runs WHERE job_id=@id' : 'SELECT @id WHERE 0', id: key.job };
    return { sql: 'SELECT trace_id FROM runs WHERE run_id=@id', id: key.run };
}

// Match both identifiers. Span ids alone can repeat across traces.
function steps({ db, key }: { db: Database.Database; key: Lookup }) {
    const jobs = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='job_runs'").get();
    const selected = selection({ key, jobs });
    const direct = 'run' in key ? `OR json_extract(e.attributes,'$."om.run_id"')=@id` : '';
    const jobRows = jobs ? `UNION ALL
        SELECT at, name || ' attempt ' || attempt,
            CASE WHEN state='failed' THEN 'failed attempt' ELSE state END, error_code
        FROM job_runs WHERE ${'job' in key ? 'job_id=@id' : 'trace_id IN linked'}` : '';
    return db.prepare<{ id: string }, Step>(`WITH linked(trace_id) AS (${selected.sql})
        SELECT started_at AS at, name, CASE WHEN failed=1 AND parent_span_id IS NULL THEN 'final failure'
            WHEN failed=1 THEN 'failed step' ELSE coalesce(outcome,'started') END AS verdict, NULL AS detail
        FROM spans WHERE trace_id IN linked
        UNION ALL
        SELECT e.occurred_at, e.operation || coalesce(' ' || e.label,''),
            CASE WHEN e.operation='model.catalog' AND instr(e.message,'fallback') THEN 'fallback'
                WHEN e.operation='http.refusal' THEN 'refusal'
                WHEN e.operation='routine.cancel' OR e.code='cancelled' OR s.outcome='cancelled' THEN 'cancelled'
                WHEN s.failed=0 AND (s.outcome IN ('ok','succeeded','completed','responded') OR s.outcome GLOB '2[0-9][0-9]') THEN 'recovered'
                WHEN s.failed=1 AND s.parent_span_id IS NULL AND (s.name=e.operation OR e.operation='http.request'
                    OR (SELECT count(*) FROM errors x WHERE x.trace_id=e.trace_id AND x.span_id=e.span_id)=1) THEN 'final failure'
                ELSE 'failure' END,
            trim(coalesce(json_extract(e.attributes,'$."om.error"'),'') || ' ' || coalesce(e.code,json_extract(e.attributes,'$."om.code"'),'') || ' ' || e.message)
        FROM errors e LEFT JOIN spans s ON e.trace_id=s.trace_id AND e.span_id=s.span_id
        WHERE e.trace_id IN linked ${direct}
        UNION ALL
        SELECT coalesce(ended_at,started_at), 'run', CASE WHEN outcome='failed' THEN 'final failure' ELSE outcome END,
            nullif(trim(coalesce(error_code,'') || ' ' || coalesce(error_message,'')),'')
        FROM runs WHERE trace_id IN linked
        ${jobRows}
        ORDER BY at, name LIMIT ${limit + 1}`).all({ id: selected.id });
}

export function explainSteps({ db, key }: { db: Database.Database; key: Lookup }): string {
    const rows = steps({ db, key });
    const visible = rows.slice(0, limit);
    const lines = visible.map(row => [row.at, row.verdict, row.name, row.detail].filter(value => value != null)
        .join('  ').replace(/\p{Cc}/gu, ' '));
    if (rows.length > limit) lines.push('results cut short');
    else if (!visible.some(row => row.detail)) lines.push('no cause was recorded');
    return lines.join('\n');
}
