/** The server's own recorder over a real trace file, read back from SQLite after it is closed. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { bindObservability } from '../src/composition/observability.js';
import { createNodeBootIo } from '../src/composition/serve.js';

export type Row = Record<string, unknown>;
type Input = Parameters<typeof bindObservability>[0];

/** @example const recorder = await openRecorder({}); await recorder.observability.timing.job(job); const rows = await recorder.errors({}); */
export async function openRecorder(optional: { clock?: Input['clock'] } = {}) {
    const root = await mkdtemp(join(tmpdir(), 'om-recorder-'));
    const path = join(root, 'observability.sqlite');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const io = createNodeBootIo({ projectRoot, studioRoot: root, ready() {} });
    const observability = await bindObservability({ config: { path, scenario: 'default', commit: 'release', capture: 'metadata' },
        openSqlite: io.openSqlite, loadModule: io.loadPluginModule, appDb: join(root, 'app.sqlite'), projectRoot,
        clock: optional.clock ?? { now: () => Date.now() }, env: {}, ownerToken: 'o'.repeat(32), sessionTokens: [] });
    const local = observability.localPort;
    if (!local || !observability.assistant) throw new Error('The recorder did not start');
    /** Closes the recorder, which writes every queued record, then reads the file. */
    async function query({ sql }: { sql: string }): Promise<Row[]> {
        await observability.dispose();
        const db = new Database(path, { readonly: true, fileMustExist: true });
        try {
            return (db.prepare(sql).all() as Row[]).map(row => typeof row.attributes === 'string' ? { ...row, attributes: JSON.parse(row.attributes) as Row } : row);
        } finally { db.close(); }
    }
    return {
        path, observability, local, assistant: observability.assistant, query,
        async errors(_required: Record<string, never>): Promise<Row[]> {
            // The table that holds an error's origin is made with the first error.
            if (!(await query({ sql: 'SELECT 1 FROM errors LIMIT 1' })).length) return [];
            return query({ sql: 'SELECT errors.*, error_facts.origin FROM errors LEFT JOIN error_facts USING (error_id) ORDER BY errors.occurred_at, errors.rowid' });
        },
        spans: ({ name }: { name: string }) => query({ sql: `SELECT trace_id AS traceId, span_id AS spanId, parent_span_id AS parentSpanId, kind, name, started_at AS startedAt,
            ended_at AS endedAt, outcome, failed, attributes FROM spans WHERE name='${name}' ORDER BY started_at, rowid` }),
        jobs: (_required: Record<string, never>) => query({ sql: 'SELECT job_id AS jobId, attempt, name, state, error_code AS code, trace_id AS traceId FROM job_runs ORDER BY at, rowid' }),
        async close(_required: Record<string, never>): Promise<void> {
            await observability.dispose();
            await rm(root, { recursive: true, force: true });
        },
    };
}
export type TestRecorder = Awaited<ReturnType<typeof openRecorder>>;
